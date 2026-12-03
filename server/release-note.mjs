// Release note no Discord: divide o texto em mensagens e posta num canal pela API REST do bot.
// Sem discord.js: só `fetch`, então roda no workflow de release sem instalar dependências.

const DISCORD_API = 'https://discord.com/api/v10';
/** Limite do Discord é 2000; sobra margem para o rodapé de continuação. */
const MESSAGE_LIMIT = 1900;
const SUPPRESS_EMBEDS = 1 << 2;

/** "0.1.22" a partir de "v0.1.22" ou "0.1.22". Devolve null se não for uma versão. */
export function versionFromTag(tag) {
  const match = /^v?(\d+\.\d+\.\d+)$/.exec(String(tag ?? '').trim());
  return match ? match[1] : null;
}

export function isChannelId(value) {
  return /^\d{17,20}$/.test(String(value ?? '').trim());
}

/** Quebra o texto em partes de até `limit`, preferindo fronteiras de parágrafo e depois de linha. */
export function splitForDiscord(text, limit = MESSAGE_LIMIT) {
  const paragraphs = String(text).replace(/\r\n/g, '\n').trim().split(/\n{2,}/);
  const parts = [];
  let current = '';
  const push = () => {
    if (current.trim()) parts.push(current.trim());
    current = '';
  };
  for (const paragraph of paragraphs) {
    if (paragraph.length > limit) {
      push();
      let chunk = '';
      for (const line of paragraph.split('\n')) {
        const piece = line.length > limit ? line.match(new RegExp(`.{1,${limit}}`, 'gs')) : [line];
        for (const part of piece) {
          if (chunk && chunk.length + part.length + 1 > limit) {
            parts.push(chunk.trim());
            chunk = '';
          }
          chunk += (chunk ? '\n' : '') + part;
        }
      }
      if (chunk.trim()) parts.push(chunk.trim());
      continue;
    }
    if (current && current.length + paragraph.length + 2 > limit) push();
    current += (current ? '\n\n' : '') + paragraph;
  }
  push();
  return parts;
}

/** Mensagens prontas para a API. `allowed_mentions` vazio: o texto nunca marca @everyone nem cargos. */
export function buildPayloads(markdown, { releaseUrl } = {}) {
  const parts = splitForDiscord(markdown);
  if (releaseUrl) parts[parts.length - 1] += `\n\n<${releaseUrl}>`;
  return parts.map((content) => ({
    content,
    allowed_mentions: { parse: [] },
    flags: SUPPRESS_EMBEDS,
  }));
}

async function sendOne({ token, channelId, payload, fetchImpl, sleep }) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const response = await fetchImpl(`${DISCORD_API}/channels/${channelId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (response.status === 429) {
      const body = await response.json().catch(() => ({}));
      await sleep(Math.min(10_000, Math.ceil((body.retry_after ?? 1) * 1000)));
      continue;
    }
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new Error(`Discord recusou a mensagem (HTTP ${response.status}): ${detail.slice(0, 200)}`);
    }
    const message = await response.json();
    return message.id;
  }
  throw new Error('Discord limitou a taxa de envio várias vezes seguidas.');
}

/** Posta o release note. Devolve os ids das mensagens criadas. */
export async function postReleaseNote({
  token,
  channelId,
  markdown,
  releaseUrl,
  fetchImpl = fetch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  if (!token?.trim()) throw new Error('DISCORD_BOT_TOKEN ausente.');
  if (!isChannelId(channelId)) throw new Error('DISCORD_RELEASE_CHANNEL_ID inválido (esperado o ID numérico do canal).');
  const ids = [];
  for (const payload of buildPayloads(markdown, { releaseUrl })) {
    ids.push(await sendOne({ token: token.trim(), channelId: String(channelId).trim(), payload, fetchImpl, sleep }));
  }
  return ids;
}
