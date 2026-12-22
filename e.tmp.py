p='scripts/viewer-bot/relay-bot.mjs'
s=open(p,encoding='utf8',newline='').read()
def r(a,b):
    global s
    assert s.count(a)==1,(a,s.count(a)); s=s.replace(a,b)
r("peerId: '', plans: [] };","peerId: '', plans: [], telemetry: [] };")
r("          if (message.type === 'relay-plan') {","""          if (message.type === 'peer-telemetry' && bot.telemetry.length < 3000) {
            // Entrada da eleição do relay: explica por que o plano trocou de pai.
            bot.telemetry.push({ t: Date.now(), from: message.from, cpu: message.cpuPercent, upload: message.uploadKbps, children: message.activeChildren, relayed: message.activeRelayedStreams, ready: message.relayReadySharerIds, failed: message.relayFailedLinks });
          }
          if (message.type === 'relay-plan') {""")
r("  console.log('[relay-bot] host: encerrando a live');\n","""  console.log('[relay-bot] host: encerrando a live');
  const telemetry = await page.evaluate(() => window.__relayBot?.telemetry ?? []).catch(() => []);
  await writeFile(join(reportsDir, 'host-telemetry.json'), JSON.stringify(telemetry), 'utf8');
""")
open(p,'w',encoding='utf8',newline='').write(s)
