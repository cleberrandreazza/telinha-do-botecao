//! Execução de ferramenta externa (yt-dlp) com limite de tempo, sem janela e
//! sem deixar processo filho vivo: o processo entra num Job Object com
//! KILL_ON_JOB_CLOSE, fechado sempre (guard com Drop). Nunca imprime stdout
//! nem argumentos.

use std::{
    ffi::c_void,
    io::Read,
    path::Path,
    process::{Child, Command, Stdio},
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
use windows::{
    core::PCWSTR,
    Win32::{
        Foundation::{CloseHandle, HANDLE},
        System::{
            JobObjects::{
                AssignProcessToJobObject, CreateJobObjectW, SetInformationJobObject,
                JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
                JobObjectExtendedLimitInformation,
            },
            Threading::{OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE},
        },
    },
};

pub(super) struct ToolOutput {
    pub ok: bool,
    pub stdout: String,
    pub stderr: String,
}

/// A lista de legendas sozinha passa de 500 KB.
const STDOUT_CAP: usize = 4 * 1024 * 1024;
const STDERR_CAP: usize = 16 * 1024;

/// Job Object: fecha o handle sempre (Drop), matando a árvore de processos.
#[cfg(windows)]
struct Job(Option<HANDLE>);

#[cfg(windows)]
impl Job {
    fn new() -> Option<Job> {
        unsafe {
            let job = Job(Some(CreateJobObjectW(None, PCWSTR::null()).ok()?));
            let handle = job.0?;
            let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const c_void,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
            .ok()?;
            Some(job)
        }
    }

    fn assign(&self, pid: u32) -> bool {
        let Some(handle) = self.0 else { return false };
        unsafe {
            let process = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, false, pid);
            let Ok(process) = process else { return false };
            let ok = AssignProcessToJobObject(handle, process).is_ok();
            let _ = CloseHandle(process);
            ok
        }
    }

    /// Fecha o job na hora (mata a árvore); o Drop depois não faz nada.
    fn kill(&mut self) {
        if let Some(handle) = self.0.take() {
            unsafe {
                let _ = CloseHandle(handle);
            }
        }
    }
}

#[cfg(windows)]
impl Drop for Job {
    fn drop(&mut self) {
        self.kill();
    }
}

/// Lê até `cap` bytes e descarta o resto, para o processo não travar no pipe.
fn read_capped<R>(mut reader: R, cap: usize) -> JoinHandle<String>
where
    R: Read + Send + 'static,
{
    thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = reader.by_ref().take(cap as u64).read_to_end(&mut buf);
        let _ = std::io::copy(&mut reader, &mut std::io::sink());
        String::from_utf8_lossy(&buf).into_owned()
    })
}

pub(super) fn run_tool(exe: &Path, args: &[String], limit: Duration) -> Result<ToolOutput, &'static str> {
    #[cfg(windows)]
    let mut job = Job::new().ok_or("sem-ferramenta")?;

    let mut command = Command::new(exe);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let mut child: Child = command.spawn().map_err(|_| "sem-ferramenta")?;

    #[cfg(windows)]
    if !job.assign(child.id()) {
        let _ = child.kill();
        return Err("sem-ferramenta");
    }

    let stdout = read_capped(child.stdout.take().unwrap(), STDOUT_CAP);
    let stderr = read_capped(child.stderr.take().unwrap(), STDERR_CAP);

    let deadline = Instant::now() + limit;
    let timed_out = loop {
        match child.try_wait() {
            Ok(None) => {
                if Instant::now() >= deadline {
                    break true;
                }
                thread::sleep(Duration::from_millis(20));
            }
            Ok(Some(_)) => break false,
            Err(_) => break true,
        }
    };

    if timed_out {
        #[cfg(windows)]
        job.kill(); // fecha o job: mata o processo e os filhos (yt-dlp abre filho)
        let _ = child.kill();
        let _ = stdout.join();
        let _ = stderr.join();
        return Err("tempo");
    }

    // Processo neto ainda vivo seguraria o pipe: o job fecha antes de esperar a leitura.
    #[cfg(windows)]
    job.kill();
    let stdout = stdout.join().unwrap_or_default();
    let stderr = stderr.join().unwrap_or_default();
    let ok = child.wait().map(|s| s.success()).unwrap_or(false);
    Ok(ToolOutput { ok, stdout, stderr })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[cfg(windows)]
    fn eco() {
        let out = run_tool(
            &Path::new("cmd.exe"),
            &["/c".to_string(), "echo ola".to_string()],
            Duration::from_secs(5),
        )
        .expect("cmd.exe");
        assert!(out.ok);
        assert!(out.stdout.contains("ola"));
    }

    #[test]
    #[cfg(windows)]
    fn tempo() {
        let start = Instant::now();
        let err = match run_tool(
            &Path::new("cmd.exe"),
            &["/c".to_string(), "ping -n 20 127.0.0.1".to_string()],
            Duration::from_millis(300),
       ) {
            Ok(_) => panic!("deveria estourar o limite"),
            Err(e) => e,
        };
        assert_eq!(err, "tempo");
        assert!(start.elapsed() < Duration::from_secs(2), "demorou demais");
    }

    #[test]
    #[cfg(windows)]
    fn neto_vivo_nao_segura_a_resposta() {
        let start = Instant::now();
        let args = ["/c", "start", "/b", "ping", "-n", "20", "127.0.0.1"].map(String::from);
        let out = run_tool(Path::new("cmd.exe"), &args, Duration::from_secs(5)).expect("cmd.exe");
        assert!(out.ok);
        assert!(start.elapsed() < Duration::from_secs(3), "esperou o neto");
    }

    #[test]
    fn sem_ferramenta() {
        let err = match run_tool(
            &Path::new("ferramenta-que-nao-existe-xyz.exe"),
            &[],
            Duration::from_secs(1),
        ) {
            Ok(_) => panic!("caminho inexistente deveria falhar"),
            Err(e) => e,
        };
        assert_eq!(err, "sem-ferramenta");
    }
}
