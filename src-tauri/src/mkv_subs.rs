//! Lê as falas das legendas embutidas num MKV sem ler o vídeo inteiro.
//!
//! O índice (Cues) feito pelo mkvmerge diz em que byte está cada fala. Com ele, ler uma fala
//! custa poucos KB, mesmo num arquivo de 140 GB. Sem índice da legenda, percorre os clusters
//! do trecho pedido. Quem chama só pede trechos que o player já baixou.

use std::collections::HashMap;

const ID_SEGMENT: u32 = 0x1853_8067;
const ID_SEEK_HEAD: u32 = 0x114D_9B74;
const ID_INFO: u32 = 0x1549_A966;
const ID_TRACKS: u32 = 0x1654_AE6B;
const ID_CUES: u32 = 0x1C53_BB6B;
const ID_CLUSTER: u32 = 0x1F43_B675;
/// Índice maior que isto é arquivo estranho: melhor recusar do que encher a memória.
const MAX_ELEMENT: u64 = 48 * 1024 * 1024;
const MAX_TEXT: usize = 64 * 1024;
/// Começo de fala guardado à parte pelo muxer: tem poucos bytes e se repete em cada fala.
const MAX_PREFIX: usize = 1024;
const SMALL_READ: usize = 4 * 1024;
const WALK_READ: usize = 1024 * 1024;

/// De onde vêm os bytes: o gateway local no app, um arquivo nos testes.
pub trait Bytes: Send {
    /// Lê até `len` bytes a partir de `start`. Menos que isso só no fim do arquivo.
    fn read_at(&mut self, start: u64, len: usize) -> Result<Vec<u8>, String>;
    /// Ligado, `read_at` devolve `NOT_READY` em vez de esperar o que ainda não foi baixado.
    fn only_ready(&mut self, _on: bool) {}
}

/// Os bytes pedidos ainda não chegaram.
pub const NOT_READY: &str = "trecho ainda não baixado";

/// Falas de `[from, to)`: a parte do trecho pedido que já dá para ler. `to == from` = nada ainda.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct ReadyCues {
    pub from: f64,
    pub to: f64,
    pub lines: Vec<SubCue>,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct SubTrack {
    pub number: u64,
    pub lang: String,
    pub name: String,
    pub codec: String,
    /// Dá para ler o texto (SRT, ASS, VTT). Legenda em imagem (PGS, VobSub) não.
    pub text: bool,
    pub forced: bool,
    pub hearing_impaired: bool,
    /// Falas no índice do arquivo; 0 quando a faixa não está no índice.
    pub indexed: usize,
    #[serde(skip)]
    packing: Packing,
}

#[derive(Debug, Clone, Default)]
enum Packing {
    #[default]
    None,
    Header(Vec<u8>),
    Zlib,
    Unsupported,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct SubCue {
    pub start: f64,
    pub end: f64,
    pub text: String,
}

#[derive(Debug, Clone, Copy)]
struct Point {
    time: u64,
    duration: Option<u64>,
    cluster: u64,
    relative: Option<u64>,
}

pub struct MkvSubs {
    bytes: Window,
    segment: u64,
    segment_end: u64,
    /// Nanossegundos por unidade de tempo do arquivo (em geral 1 ms).
    scale: u64,
    tracks: Vec<SubTrack>,
    points: HashMap<u64, Vec<Point>>,
    /// Começo de cada cluster conhecido (tempo, posição), em ordem.
    clusters: Vec<(u64, u64)>,
    first_cluster: Option<u64>,
}

/// Janela de leitura: evita um pedido por elemento.
struct Window {
    source: Box<dyn Bytes>,
    start: u64,
    data: Vec<u8>,
    /// Algum pedido desde a última leitura caiu num trecho que não foi baixado.
    missing: bool,
}

impl Window {
    fn get(&mut self, at: u64, len: usize, chunk: usize) -> Result<&[u8], String> {
        // Índice estragado pode apontar para qualquer posição de 64 bits.
        at.checked_add(len.max(chunk) as u64).ok_or("posição inválida no MKV")?;
        let inside = at >= self.start && at + len as u64 <= self.start + self.data.len() as u64;
        if !inside {
            // Repetir com menos bytes não adianta: só faria mais pedidos ao gateway.
            if self.missing {
                return Err(NOT_READY.into());
            }
            self.data = self.source.read_at(at, len.max(chunk)).inspect_err(|error| self.missing = error == NOT_READY)?;
            self.start = at;
            if self.data.len() < len {
                return Err("fim do arquivo".into());
            }
        }
        let from = (at - self.start) as usize;
        Ok(&self.data[from..from + len])
    }

    /// Cabeçalho do elemento em `at`: (id, começo do conteúdo, tamanho). Tamanho `None` = aberto.
    fn header(&mut self, at: u64, chunk: usize) -> Result<(u32, u64, Option<u64>), String> {
        // Perto do fim pode haver menos de 12 bytes: tenta com o que existe.
        let mut len = 12;
        let bytes = loop {
            match self.get(at, len, chunk) {
                Ok(bytes) => break bytes.to_vec(),
                Err(_) if len > 2 => len -= 1,
                Err(error) => return Err(error),
            }
        };
        let (id, id_len) = element_id(&bytes).ok_or("elemento inválido")?;
        let (size, size_len) = vint(&bytes[id_len..]).ok_or("tamanho inválido")?;
        Ok((id, at + (id_len + size_len) as u64, size))
    }
}

fn element_id(bytes: &[u8]) -> Option<(u32, usize)> {
    let len = bytes.first()?.leading_zeros() as usize + 1;
    if len > 4 || bytes.len() < len {
        return None;
    }
    Some((bytes[..len].iter().fold(0u32, |value, byte| value << 8 | u32::from(*byte)), len))
}

/// Inteiro de tamanho variável do EBML. `None` no valor = tamanho desconhecido.
fn vint(bytes: &[u8]) -> Option<(Option<u64>, usize)> {
    let first = *bytes.first()?;
    let len = first.leading_zeros() as usize + 1;
    if len > 8 || bytes.len() < len {
        return None;
    }
    let mask = if len == 8 { 0 } else { 0xFFu8 >> len };
    let value = bytes[1..len].iter().fold(u64::from(first & mask), |value, byte| value << 8 | u64::from(*byte));
    let unknown = value == (1u64 << (7 * len)) - 1;
    Some((if unknown { None } else { Some(value) }, len))
}

/// Elementos filhos de um bloco já na memória. Conteúdo cortado encerra a lista.
fn children(data: &[u8]) -> Vec<(u32, &[u8])> {
    let mut out = Vec::new();
    let mut at = 0;
    while at < data.len() {
        let Some((id, id_len)) = element_id(&data[at..]) else { break };
        let Some((Some(size), size_len)) = vint(&data[at + id_len..]) else { break };
        let from = at + id_len + size_len;
        let Some(to) = usize::try_from(size).ok().and_then(|size| from.checked_add(size)).filter(|to| *to <= data.len()) else { break };
        out.push((id, &data[from..to]));
        at = to;
    }
    out
}

fn uint(data: &[u8]) -> u64 {
    data.iter().take(8).fold(0, |value, byte| value << 8 | u64::from(*byte))
}

fn string(data: &[u8]) -> String {
    String::from_utf8_lossy(data).trim_end_matches('\0').trim().to_string()
}

fn parse_track(data: &[u8]) -> Option<SubTrack> {
    let mut track = SubTrack {
        number: 0, lang: "eng".into(), name: String::new(), codec: String::new(), text: false,
        forced: false, hearing_impaired: false, indexed: 0, packing: Packing::None,
    };
    let mut kind = 0;
    let mut ietf = None;
    for (id, body) in children(data) {
        match id {
            0xD7 => track.number = uint(body),
            0x83 => kind = uint(body),
            // Sem o campo, a especificação manda ler "eng".
            0x22_B59C => track.lang = string(body),
            0x22_B59D => ietf = Some(string(body)),
            0x536E => track.name = string(body),
            0x86 => track.codec = string(body),
            0x55AA => track.forced = uint(body) == 1,
            0x55AB => track.hearing_impaired = uint(body) == 1,
            0x6D80 => track.packing = parse_packing(body),
            _ => {}
        }
    }
    if let Some(ietf) = ietf.filter(|value| !value.is_empty()) {
        track.lang = ietf;
    }
    track.text = matches!(track.codec.as_str(), "S_TEXT/UTF8" | "S_TEXT/ASCII" | "S_TEXT/ASS" | "S_TEXT/SSA" | "S_ASS" | "S_SSA" | "S_TEXT/WEBVTT")
        && !matches!(track.packing, Packing::Unsupported);
    (kind == 0x11 && track.number > 0).then_some(track)
}

fn parse_packing(data: &[u8]) -> Packing {
    let encodings: Vec<_> = children(data).into_iter().filter(|(id, _)| *id == 0x6240).collect();
    let [(_, encoding)] = encodings.as_slice() else {
        return if encodings.is_empty() { Packing::None } else { Packing::Unsupported };
    };
    for (id, body) in children(encoding) {
        match id {
            // Cifrado.
            0x5035 => return Packing::Unsupported,
            0x5034 => {
                let fields = children(body);
                let algo = fields.iter().find(|(id, _)| *id == 0x4254).map_or(0, |(_, body)| uint(body));
                let settings = fields.iter().find(|(id, _)| *id == 0x4255).map_or(&[][..], |(_, body)| body);
                return match algo {
                    0 => Packing::Zlib,
                    3 if settings.len() <= MAX_PREFIX => Packing::Header(settings.to_vec()),
                    _ => Packing::Unsupported,
                };
            }
            _ => {}
        }
    }
    Packing::Zlib
}

fn unpack(packing: &Packing, data: &[u8]) -> Option<Vec<u8>> {
    match packing {
        Packing::None => Some(data.to_vec()),
        Packing::Header(prefix) => Some([prefix.as_slice(), data].concat()),
        Packing::Zlib => {
            use std::io::Read;
            let mut out = Vec::new();
            flate2::read::ZlibDecoder::new(data).take(MAX_TEXT as u64).read_to_end(&mut out).ok()?;
            Some(out)
        }
        Packing::Unsupported => None,
    }
}

/// Texto da fala. No ASS, o texto vem depois de 8 campos separados por vírgula.
fn cue_text(codec: &str, data: &[u8]) -> String {
    let text = String::from_utf8_lossy(data).trim_matches('\0').trim().to_string();
    if codec.contains("ASS") || codec.contains("SSA") {
        return text.splitn(9, ',').nth(8).unwrap_or_default().to_string();
    }
    text
}

/// (faixa, tempo relativo ao cluster, conteúdo) de um Block ou SimpleBlock sem lacing.
fn parse_block(data: &[u8]) -> Option<(u64, i64, &[u8])> {
    let (track, len) = vint(data)?;
    let rest = data.get(len..)?;
    let time = i64::from(i16::from_be_bytes([*rest.first()?, *rest.get(1)?]));
    if rest.get(2)? & 0x06 != 0 {
        return None;
    }
    Some((track?, time, rest.get(3..)?))
}

impl MkvSubs {
    pub fn open(source: Box<dyn Bytes>) -> Result<Self, String> {
        let mut bytes = Window { source, start: 0, data: Vec::new(), missing: false };
        let (id, body, size) = bytes.header(0, 256 * 1024)?;
        if id != 0x1A45_DFA3 {
            return Err("o arquivo não é MKV".into());
        }
        let (id, segment, segment_size) = bytes.header(body + size.ok_or("cabeçalho MKV inválido")?, 256 * 1024)?;
        if id != ID_SEGMENT {
            return Err("MKV sem segmento".into());
        }
        let mut file = Self {
            bytes, segment, scale: 1_000_000, tracks: Vec::new(), points: HashMap::new(), clusters: Vec::new(), first_cluster: None,
            segment_end: segment_size.map_or(u64::MAX, |size| segment.saturating_add(size)),
        };
        let mut seen: Vec<u64> = Vec::new();
        let mut wanted: Vec<u64> = Vec::new();
        let mut at = segment;
        while at < file.segment_end {
            let Ok((id, body, size)) = file.bytes.header(at, 256 * 1024) else { break };
            if id == ID_CLUSTER {
                file.first_cluster = Some(at);
                break;
            }
            let Some(size) = size else { break };
            seen.push(at);
            file.master(id, body, size, &mut wanted)?;
            at = body + size;
        }
        // O que o SeekHead aponta mais adiante (as Cues costumam ficar no fim).
        while let Some(at) = wanted.pop() {
            if seen.contains(&at) || seen.len() > 32 {
                continue;
            }
            seen.push(at);
            let (id, body, size) = file.bytes.header(at, SMALL_READ)?;
            file.master(id, body, size.unwrap_or(0), &mut wanted)?;
        }
        file.clusters.sort_unstable();
        file.clusters.dedup();
        for track in &mut file.tracks {
            if let Some(points) = file.points.get_mut(&track.number) {
                points.sort_by_key(|point| point.time);
                track.indexed = points.len();
            }
        }
        Ok(file)
    }

    fn master(&mut self, id: u32, body: u64, size: u64, wanted: &mut Vec<u64>) -> Result<(), String> {
        if !matches!(id, ID_SEEK_HEAD | ID_INFO | ID_TRACKS | ID_CUES) {
            return Ok(());
        }
        if size > MAX_ELEMENT {
            return Err("índice do MKV grande demais".into());
        }
        let data = self.bytes.get(body, size as usize, SMALL_READ)?.to_vec();
        match id {
            ID_SEEK_HEAD => {
                for (_, seek) in children(&data).into_iter().filter(|(id, _)| *id == 0x4DBB) {
                    let fields = children(seek);
                    let target = fields.iter().find(|(id, _)| *id == 0x53AB).map_or(0, |(_, body)| uint(body) as u32);
                    let position = fields.iter().find(|(id, _)| *id == 0x53AC).map(|(_, body)| uint(body));
                    if let (ID_SEEK_HEAD | ID_INFO | ID_TRACKS | ID_CUES, Some(position)) = (target, position) {
                        wanted.push(self.segment.saturating_add(position));
                    }
                }
            }
            ID_INFO => {
                if let Some((_, scale)) = children(&data).into_iter().find(|(id, _)| *id == 0x2A_D7B1) {
                    self.scale = uint(scale).max(1);
                }
            }
            ID_TRACKS => self.tracks = children(&data).into_iter().filter(|(id, _)| *id == 0xAE).filter_map(|(_, body)| parse_track(body)).collect(),
            _ => self.cues(&data),
        }
        Ok(())
    }

    fn cues(&mut self, data: &[u8]) {
        for (_, point) in children(data).into_iter().filter(|(id, _)| *id == 0xBB) {
            let fields = children(point);
            let time = fields.iter().find(|(id, _)| *id == 0xB3).map_or(0, |(_, body)| uint(body));
            for (_, position) in fields.iter().filter(|(id, _)| *id == 0xB7) {
                let fields = children(position);
                let field = |wanted: u32| fields.iter().find(|(id, _)| *id == wanted).map(|(_, body)| uint(body));
                let (Some(track), Some(cluster)) = (field(0xF7), field(0xF1)) else { continue };
                let cluster = self.segment.saturating_add(cluster);
                self.clusters.push((time, cluster));
                self.points.entry(track).or_default().push(Point { time, duration: field(0xB2), cluster, relative: field(0xF0) });
            }
        }
    }

    pub fn tracks(&self) -> &[SubTrack] {
        &self.tracks
    }

    fn seconds(&self, ticks: u64) -> f64 {
        ticks as f64 * self.scale as f64 / 1e9
    }

    /// Horários das falas da faixa, do filme inteiro, só pelo índice. Vale até para legenda em imagem.
    pub fn timeline(&self, track: u64) -> Vec<(f64, f64)> {
        self.points.get(&track).into_iter().flatten().map(|point| {
            let start = self.seconds(point.time);
            (start, start + point.duration.map_or(2.0, |duration| self.seconds(duration)))
        }).collect()
    }

    /// Falas da faixa que começam em `[from, to)`, em segundos, só com o que já foi baixado:
    /// pedir um pedaço que falta tiraria banda do vídeo. Depois de um salto, o que vem antes de
    /// `position` costuma faltar; aí o trecho começa em `position`.
    pub fn read(&mut self, number: u64, from: f64, to: f64, position: f64) -> Result<ReadyCues, String> {
        let track = self.tracks.iter().find(|track| track.number == number && track.text).cloned().ok_or("faixa de legenda sem texto")?;
        self.bytes.source.only_ready(true);
        let mut found = self.read_ready(&track, from, to);
        if from < position && position < to && found.as_ref().is_ok_and(|found| found.to <= position) {
            found = self.read_ready(&track, position, to);
        }
        self.bytes.source.only_ready(false);
        self.bytes.missing = false;
        found
    }

    fn read_ready(&mut self, track: &SubTrack, from: f64, to: f64) -> Result<ReadyCues, String> {
        self.bytes.missing = false;
        let mut lines = Vec::new();
        let mut reached = from;
        let read = if track.indexed > 0 { self.read_indexed(track, from, to, &mut lines, &mut reached) } else { self.read_walking(track, from, to, &mut lines, &mut reached) };
        // Faltou um pedaço: vale o que veio antes dele.
        let to = if self.bytes.missing { reached.clamp(from, to.max(from)) } else { read.map(|()| to)? };
        lines.retain(|cue| cue.start >= from && cue.start < to && !cue.text.is_empty());
        lines.sort_by(|a, b| a.start.total_cmp(&b.start));
        lines.dedup();
        Ok(ReadyCues { from, to, lines })
    }

    /// `reached` avança até onde a leitura está completa.
    fn read_indexed(&mut self, track: &SubTrack, from: f64, to: f64, out: &mut Vec<SubCue>, reached: &mut f64) -> Result<(), String> {
        let points: Vec<Point> = self.points.get(&track.number).into_iter().flatten().copied()
            .filter(|point| (from..to).contains(&self.seconds(point.time))).collect();
        let mut bodies: HashMap<u64, u64> = HashMap::new();
        let mut walked: Vec<u64> = Vec::new();
        for point in points {
            *reached = self.seconds(point.time);
            if let Some(relative) = point.relative {
                let body = match bodies.get(&point.cluster) {
                    Some(body) => *body,
                    None => {
                        let (id, body, _) = self.bytes.header(point.cluster, SMALL_READ)?;
                        if id != ID_CLUSTER {
                            return Err("índice do MKV aponta para o lugar errado".into());
                        }
                        bodies.insert(point.cluster, body);
                        body
                    }
                };
                let (id, start, size) = self.bytes.header(body.saturating_add(relative), SMALL_READ)?;
                let size = size.unwrap_or(u64::MAX);
                if matches!(id, 0xA0 | 0xA3) && size <= MAX_TEXT as u64 {
                    let data = self.bytes.get(start, size as usize, SMALL_READ)?.to_vec();
                    if let Some(cue) = self.cue(track, id, &data, None, Some(point)) {
                        out.push(cue);
                        continue;
                    }
                }
            }
            // Índice sem a posição exata da fala: lê o cluster dela, uma vez só.
            if !walked.contains(&point.cluster) {
                walked.push(point.cluster);
                self.walk_cluster(track, point.cluster, out)?;
                if self.bytes.missing {
                    break;
                }
            }
        }
        Ok(())
    }

    fn read_walking(&mut self, track: &SubTrack, from: f64, to: f64, out: &mut Vec<SubCue>, reached: &mut f64) -> Result<(), String> {
        // Um cluster dura poucos segundos: começa no último índice antes do trecho.
        let known = self.clusters.iter().rev().find(|(time, _)| self.seconds(*time) <= from).map(|(_, at)| *at);
        let mut at = known.or(self.first_cluster).ok_or("MKV sem clusters")?;
        while at < self.segment_end {
            let Some((time, next)) = self.walk_cluster(track, at, out)? else { break };
            *reached = reached.max(self.seconds(time));
            let position = self.clusters.partition_point(|entry| *entry < (time, at));
            if self.clusters.get(position) != Some(&(time, at)) {
                self.clusters.insert(position, (time, at));
            }
            if self.seconds(time) >= to {
                break;
            }
            at = next;
        }
        Ok(())
    }

    /// Junta as falas da faixa no cluster em `at`. Devolve (tempo do cluster, começo do próximo elemento).
    fn walk_cluster(&mut self, track: &SubTrack, at: u64, out: &mut Vec<SubCue>) -> Result<Option<(u64, u64)>, String> {
        let Ok((id, mut inner, size)) = self.bytes.header(at, WALK_READ) else { return Ok(None) };
        // Entre clusters podem vir Cues, Tags e Void: pula.
        if id != ID_CLUSTER {
            let Some(size) = size else { return Ok(None) };
            return if inner + size >= self.segment_end { Ok(None) } else { self.walk_cluster_after(track, inner + size, out) };
        }
        let end = size.map_or(self.segment_end, |size| inner + size);
        let mut time = 0;
        while inner < end {
            let Ok((id, body, size)) = self.bytes.header(inner, WALK_READ) else { return Ok(None) };
            // Cluster de tamanho aberto termina no próximo elemento de nível 1.
            if matches!(id, ID_CLUSTER | ID_CUES | ID_SEEK_HEAD | ID_TRACKS | ID_INFO) {
                break;
            }
            let size = size.ok_or("bloco MKV sem tamanho")?;
            if id == 0xE7 {
                time = uint(self.bytes.get(body, size.min(8) as usize, WALK_READ)?);
            } else if matches!(id, 0xA0 | 0xA3) && size <= MAX_TEXT as u64 {
                let data = self.bytes.get(body, size as usize, WALK_READ)?.to_vec();
                if let Some(cue) = self.cue(track, id, &data, Some(time), None) {
                    out.push(cue);
                }
            }
            inner = body + size;
        }
        Ok(Some((time, inner)))
    }

    fn walk_cluster_after(&mut self, track: &SubTrack, mut at: u64, out: &mut Vec<SubCue>) -> Result<Option<(u64, u64)>, String> {
        loop {
            let Ok((id, body, size)) = self.bytes.header(at, WALK_READ) else { return Ok(None) };
            if id == ID_CLUSTER {
                return self.walk_cluster(track, at, out);
            }
            let Some(size) = size else { return Ok(None) };
            at = body + size;
            if at >= self.segment_end {
                return Ok(None);
            }
        }
    }

    fn cue(&self, track: &SubTrack, id: u32, data: &[u8], cluster: Option<u64>, point: Option<Point>) -> Option<SubCue> {
        let mut duration = point.and_then(|point| point.duration);
        let block = if id == 0xA3 {
            data
        } else {
            let fields = children(data);
            duration = fields.iter().find(|(id, _)| *id == 0x9B).map(|(_, body)| uint(body)).or(duration);
            fields.iter().find(|(id, _)| *id == 0xA1).map(|(_, body)| *body)?
        };
        let (number, relative, payload) = parse_block(block)?;
        if number != track.number {
            return None;
        }
        let ticks = match (point, cluster) {
            (Some(point), _) => point.time,
            (None, Some(cluster)) => cluster.saturating_add_signed(relative),
            _ => return None,
        };
        let start = self.seconds(ticks);
        Some(SubCue { start, end: start + duration.map_or(3.0, |duration| self.seconds(duration)), text: cue_text(&track.codec, &unpack(&track.packing, payload)?) })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Memory(Vec<u8>, std::sync::Arc<std::sync::atomic::AtomicUsize>);
    impl Bytes for Memory {
        fn read_at(&mut self, start: u64, len: usize) -> Result<Vec<u8>, String> {
            let from = (start as usize).min(self.0.len());
            let data = self.0[from..(from + len).min(self.0.len())].to_vec();
            self.1.fetch_add(data.len(), std::sync::atomic::Ordering::Relaxed);
            Ok(data)
        }
    }

    fn el(id: &[u8], body: &[u8]) -> Vec<u8> {
        let size = (body.len() as u64 | 1 << 56).to_be_bytes();
        [id, &size, body].concat()
    }
    fn num(id: &[u8], value: u64) -> Vec<u8> {
        el(id, &value.to_be_bytes())
    }

    #[test]
    fn prefixo_gigante_nao_e_copiado_em_cada_fala() {
        let packing = |size: usize| {
            let settings = [num(&[0x42, 0x54], 3), el(&[0x42, 0x55], &vec![b'a'; size])].concat();
            parse_packing(&el(&[0x62, 0x40], &el(&[0x50, 0x34], &settings)))
        };
        assert!(matches!(packing(8), Packing::Header(prefix) if prefix.len() == 8));
        assert!(matches!(packing(2 * 1024 * 1024), Packing::Unsupported));
    }

    #[test]
    fn indice_apontando_para_o_fim_dos_64_bits_nao_derruba_a_leitura() {
        for bad in [u64::MAX, u64::MAX - 5, u64::MAX - 100, 1 << 56] {
            for (seek, cluster, relative) in [(bad, 0, 0), (0, bad, 0), (0, 0, bad)] {
                let head = el(&[0x11, 0x4D, 0x9B, 0x74], &el(&[0x4D, 0xBB], &[num(&[0x53, 0xAB], u64::from(ID_CUES)), num(&[0x53, 0xAC], seek)].concat()));
                let track = el(&[0xAE], &[num(&[0xD7], 2), num(&[0x83], 0x11), el(&[0x86], b"S_TEXT/UTF8")].concat());
                let position = [num(&[0xF7], 2), num(&[0xF1], cluster), num(&[0xF0], relative)].concat();
                let cues = el(&[0x1C, 0x53, 0xBB, 0x6B], &el(&[0xBB], &[num(&[0xB3], 0), el(&[0xB7], &position)].concat()));
                let body = [head, el(&[0x16, 0x54, 0xAE, 0x6B], &track), cues].concat();
                let data = [el(&[0x1A, 0x45, 0xDF, 0xA3], &[]), el(&[0x18, 0x53, 0x80, 0x67], &body)].concat();
                if let Ok(mut file) = MkvSubs::open(Box::new(Memory(data, Default::default()))) {
                    let _ = file.read(2, 0.0, 60.0, 0.0);
                }
            }
        }
    }
    fn block(track: u8, time: i16, duration: u64, text: &[u8]) -> Vec<u8> {
        let data = [&[0x80 | track][..], &time.to_be_bytes(), &[0], text].concat();
        el(&[0xA0], &[el(&[0xA1], &data), num(&[0x9B], duration)].concat())
    }
    fn track(number: u64, codec: &str, lang: &str, extra: Vec<u8>) -> Vec<u8> {
        el(&[0xAE], &[num(&[0xD7], number), num(&[0x83], 0x11), el(&[0x86], codec.as_bytes()), el(&[0x22, 0xB5, 0x9C], lang.as_bytes()), extra].concat())
    }

    /// Dois clusters com 200 KB de "vídeo" cada; faixa 2 SRT, faixa 3 ASS com cabeçalho removido.
    fn sample(index: bool, relative: bool) -> Vec<u8> {
        let strip = el(&[0x6D, 0x80], &el(&[0x62, 0x40], &el(&[0x50, 0x34], &[num(&[0x42, 0x54], 3), el(&[0x42, 0x55], b"0,0,")].concat())));
        let info = el(&0x1549_A966u32.to_be_bytes(), &num(&[0x2A, 0xD7, 0xB1], 1_000_000));
        let tracks = el(&0x1654_AE6Bu32.to_be_bytes(), &[track(2, "S_TEXT/UTF8", "eng", vec![]), track(3, "S_TEXT/ASS", "por", strip), track(4, "S_HDMV/PGS", "eng", vec![])].concat());
        let video = el(&[0xA3], &[&[0x81, 0, 0, 0][..], &vec![7u8; 200_000]].concat());
        let make = |time: u64, blocks: Vec<Vec<u8>>| {
            let stamp = num(&[0xE7], time);
            let mut offsets = Vec::new();
            let mut body = [stamp, video.clone()].concat();
            for item in blocks {
                offsets.push(body.len() as u64);
                body.extend(item);
            }
            (el(&0x1F43_B675u32.to_be_bytes(), &body), offsets)
        };
        let (one, first) = make(0, vec![block(2, 1_000, 1_500, b"Hello."), block(3, 1_100, 900, "Default,,0,0,0,,Olá, mundo.".as_bytes())]);
        let (two, second) = make(10_000, vec![block(2, 500, 2_000, b"Come with me\nif you want to live.")]);
        let head = [info, tracks].concat();
        let at_one = head.len() as u64;
        let at_two = at_one + one.len() as u64;
        let seek = |position: u64| el(&0x114D_9B74u32.to_be_bytes(), &el(&[0x4D, 0xBB], &[el(&[0x53, 0xAB], &0x1C53_BB6Bu32.to_be_bytes()), num(&[0x53, 0xAC], position)].concat()));
        // O SeekHead vai no começo e tem tamanho fixo: desloca tudo o que vem depois.
        let shift = if index { seek(0).len() as u64 } else { 0 };
        let cue = |time, cluster: u64, rel: u64, duration| {
            let mut fields = [num(&[0xF7], 2), num(&[0xF1], cluster + shift), num(&[0xB2], duration)].concat();
            if relative { fields.extend(num(&[0xF0], rel)); }
            el(&[0xBB], &[num(&[0xB3], time), el(&[0xB7], &fields)].concat())
        };
        let cues = el(&0x1C53_BB6Bu32.to_be_bytes(), &[cue(1_000, at_one, first[0], 1_500), cue(10_500, at_two, second[0], 2_000)].concat());
        let media = [head, one, two].concat();
        let body = if index { [seek(shift + media.len() as u64), media, cues].concat() } else { media };
        [el(&0x1A45_DFA3u32.to_be_bytes(), &[]), el(&0x1853_8067u32.to_be_bytes(), &body)].concat()
    }

    fn open(data: Vec<u8>) -> (MkvSubs, std::sync::Arc<std::sync::atomic::AtomicUsize>) {
        let read = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        (MkvSubs::open(Box::new(Memory(data, read.clone()))).unwrap(), read)
    }

    #[test]
    fn faixas_dizem_idioma_e_se_tem_texto() {
        let (file, _) = open(sample(false, false));
        let seen: Vec<_> = file.tracks().iter().map(|track| (track.number, track.lang.as_str(), track.text)).collect();
        assert_eq!(seen, [(2, "eng", true), (3, "por", true), (4, "eng", false)]);
    }

    #[test]
    fn sem_indice_percorre_os_clusters_do_trecho() {
        let (mut file, _) = open(sample(false, false));
        let cues = file.read(2, 0.0, 60.0, 0.0).unwrap().lines;
        assert_eq!(cues, [
            SubCue { start: 1.0, end: 2.5, text: "Hello.".into() },
            SubCue { start: 10.5, end: 12.5, text: "Come with me\nif you want to live.".into() },
        ]);
        assert_eq!(file.read(2, 5.0, 60.0, 0.0).unwrap().lines.len(), 1);
        assert!(file.read(2, 20.0, 60.0, 0.0).unwrap().lines.is_empty());
    }

    #[test]
    fn com_indice_le_so_as_falas_sem_ler_o_video() {
        let (mut file, read) = open(sample(true, true));
        assert_eq!(file.tracks()[0].indexed, 2);
        assert_eq!(file.timeline(2), [(1.0, 2.5), (10.5, 12.5)]);
        read.store(0, std::sync::atomic::Ordering::Relaxed);
        let cues = file.read(2, 5.0, 60.0, 0.0).unwrap().lines;
        assert_eq!(cues, [SubCue { start: 10.5, end: 12.5, text: "Come with me\nif you want to live.".into() }]);
        assert!(read.load(std::sync::atomic::Ordering::Relaxed) < 20_000, "leu o vídeo junto");
    }

    #[test]
    fn indice_sem_posicao_exata_le_o_cluster() {
        let (mut file, _) = open(sample(true, false));
        assert_eq!(file.read(2, 0.0, 60.0, 0.0).unwrap().lines.len(), 2);
    }

    #[test]
    fn ass_com_cabecalho_removido_devolve_so_o_texto() {
        let (mut file, _) = open(sample(false, false));
        assert_eq!(file.read(3, 0.0, 60.0, 0.0).unwrap().lines[0].text, "Olá, mundo.");
    }

    #[test]
    fn legenda_em_imagem_nao_tem_texto_para_ler() {
        let (mut file, _) = open(sample(false, false));
        assert!(file.read(4, 0.0, 60.0, 0.0).is_err());
    }

    #[test]
    fn arquivo_que_nao_e_mkv_e_recusado() {
        let read = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        assert!(MkvSubs::open(Box::new(Memory(b"\0\0\0\x20ftypisom............".to_vec(), read))).is_err());
    }

    #[test]
    fn indice_grande_demais_ou_cortado_nao_derruba() {
        assert!(children(&[0xBB, 0x01, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFE, 1]).is_empty());
        assert!(children(&[0xBB]).is_empty());
        assert!(vint(&[0x00]).is_none());
        let data = sample(false, false);
        for cut in [10, 40, 200, 5_000] {
            let read = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
            let _ = MkvSubs::open(Box::new(Memory(data[..cut].to_vec(), read))).map(|mut file| file.read(2, 0.0, 60.0, 0.0));
        }
    }

    /// Só os trechos de `ready` já foram baixados.
    struct Partial(Vec<u8>, std::sync::Arc<std::sync::Mutex<Vec<std::ops::Range<usize>>>>, bool);
    impl Bytes for Partial {
        fn read_at(&mut self, start: u64, len: usize) -> Result<Vec<u8>, String> {
            let from = (start as usize).min(self.0.len());
            let to = (from + len).min(self.0.len());
            if self.2 && !self.1.lock().unwrap().iter().any(|range| range.start <= from && to <= range.end) {
                return Err(NOT_READY.into());
            }
            Ok(self.0[from..to].to_vec())
        }
        fn only_ready(&mut self, on: bool) {
            self.2 = on;
        }
    }

    #[test]
    fn trecho_que_falta_nao_e_pedido_e_nao_vira_fala_perdida() {
        for (index, relative) in [(true, true), (true, false), (false, false)] {
            let data = sample(index, relative);
            let len = data.len();
            let ready = std::sync::Arc::new(std::sync::Mutex::new(vec![0..len / 2]));
            let mut file = MkvSubs::open(Box::new(Partial(data, ready.clone(), false))).unwrap();
            // O segundo cluster falta: entrega o primeiro e diz até onde foi, sem erro.
            let found = file.read(2, 0.0, 60.0, 0.0).unwrap();
            assert!(found.to < 10.6, "{found:?}");
            assert!(found.lines.iter().all(|line| line.start < found.to));
            // Pulou para os 10 s: o que ficou antes falta, mas dali em diante dá para ler.
            *ready.lock().unwrap() = vec![len / 2 - 30_000..len];
            file.bytes.data.clear();
            if index {
                let found = file.read(2, 0.0, 60.0, 10.0).unwrap();
                assert_eq!((found.from, found.to, found.lines.len()), (10.0, 60.0, 1));
            }
            // Nada baixado: nenhuma fala, e o trecho para antes da primeira que falta.
            ready.lock().unwrap().clear();
            file.bytes.data.clear();
            let found = file.read(2, 0.0, 60.0, 10.0).unwrap();
            assert!(found.lines.is_empty() && found.to < 10.6, "{found:?}");
            *ready.lock().unwrap() = vec![0..len];
            assert_eq!(file.read(2, 0.0, 60.0, 0.0).unwrap().lines.len(), 2);
        }
    }

    /// Arquivo de verdade (mkvmerge/ffmpeg): `TELINHA_TEST_MKV=caminho cargo test mkv_real -- --ignored --nocapture`.
    #[test]
    #[ignore = "precisa de um MKV real"]
    fn mkv_real_le_as_falas() {
        struct Disk(std::fs::File, u64);
        impl Bytes for Disk {
            fn read_at(&mut self, start: u64, len: usize) -> Result<Vec<u8>, String> {
                use std::io::{Read, Seek, SeekFrom};
                self.0.seek(SeekFrom::Start(start)).map_err(|e| e.to_string())?;
                let mut data = Vec::new();
                self.0.by_ref().take(len as u64).read_to_end(&mut data).map_err(|e| e.to_string())?;
                self.1 += data.len() as u64;
                Ok(data)
            }
        }
        let path = std::env::var("TELINHA_TEST_MKV").unwrap();
        let mut file = MkvSubs::open(Box::new(Disk(std::fs::File::open(path).unwrap(), 0))).unwrap();
        for track in file.tracks().to_vec() {
            println!("{track:?} linha do tempo: {}", file.timeline(track.number).len());
            if track.text {
                let cues = file.read(track.number, 0.0, 1e6, 0.0).unwrap().lines;
                println!("  {} falas; {:?} … {:?}", cues.len(), cues.first(), cues.last());
            }
        }
    }
}
