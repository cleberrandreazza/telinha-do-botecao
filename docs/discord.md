# Integração Discord no Desktop

## Fluxo

1. O app Desktop abre o OAuth2 no navegador e solicita somente `identify`. O retorno por `telinha://` guarda uma sessão de identidade no app.
2. Com **Seguir o Discord** ligado, o app envia a sessão OAuth ao servidor (`discord-voice-state`). O servidor descobre o canal de voz da pessoa pelo bot, conectado ao Discord Gateway (`server/discord-gateway.mjs`).
3. O servidor valida a sessão, cria ou reutiliza o código da sala associado a `guild_id + channel_id` em `discord_voice_rooms` e restringe a entrada a clientes Desktop que reportam o mesmo vínculo.
4. Ao sair da call, o servidor espera 10 segundos (`DISCORD_VOICE_GRACE_MS`) antes de tirar a pessoa da sala do Discord. Quem já está em outra sala não é trocado sozinho.
5. O Rich Presence anuncia a transmissão no perfil Discord. O Pet dos participantes na mesma sala recebe alerta via sinalização. O servidor de sinalização não publica mensagens em canais.

O estado de voz vem do Gateway. O servidor ainda aceita `guildId` e `channelId` enviados pelo cliente quando o Gateway está fora, mas o app atual não envia esses campos: sem o bot, **Seguir o Discord** não funciona. Clientes Web não podem entrar nas salas restritas associadas ao Discord.

## Bot no servidor do Discord

O bot precisa estar no servidor onde a call acontece e enxergar o canal de voz. As intents são `GUILDS` e `GUILD_VOICE_STATES`; nenhuma é privilegiada.

Convite: <https://discord.com/oauth2/authorize?client_id=1576204543526703144&permissions=0&scope=bot%20applications.commands>

O link precisa trazer `scope=bot`. Sem ele, vale a instalação padrão do Developer Portal, que em dezembro de 2026 só inclui `applications.commands` e não coloca o bot no servidor. O passo a passo para usuários está no [README](../README.md#coloque-o-bot-no-seu-servidor-do-discord).

## Configuração do servidor

Configure no serviço de sinalização (Render), nunca no frontend:

- `DATABASE_URL`: PostgreSQL para persistir sessões e vínculos de canais.
- `DISCORD_TOKEN_ENCRYPTION_KEY`: chave base64 de 32 bytes para AES-256-GCM.
- `DISCORD_CLIENT_ID`: Application ID do app Discord.
- `DISCORD_CLIENT_SECRET`: segredo OAuth do app.
- `DISCORD_BOT_TOKEN`: token do bot, usado para ler os canais de voz. Sem ele, o Gateway não inicia.
- `DISCORD_REDIRECT_URI`: callback OAuth exato, por exemplo `https://SEU-SERVICO.onrender.com/discord/callback`.
- `PUBLIC_WEB_URL`: origem HTTPS usada na conta OAuth, por exemplo `https://telinha-do-botecao.vercel.app`.

Cadastre a mesma `DISCORD_REDIRECT_URI` em OAuth2 Redirects no Discord Developer Portal. Gere a chave localmente:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
```

Não versionar nem compartilhar `DATABASE_URL`, `DISCORD_CLIENT_SECRET`, `DISCORD_BOT_TOKEN` ou `DISCORD_TOKEN_ENCRYPTION_KEY`.

## Local RPC

O app usa o IPC local do Discord para o Rich Presence. O comando `GET_SELECTED_VOICE_CHANNEL` ainda existe no Rust, mas exige o escopo `rpc`, liberado só para testers, e não participa mais do **Seguir o Discord**.

## Bot de release

O workflow de release notes publica no canal de releases com o mesmo segredo `DISCORD_BOT_TOKEN`, configurado à parte no GitHub Actions, e exige permissão de envio naquele canal. O servidor de sinalização não usa `discord.js`, não tem o comando `/telinha` e não anuncia lives.

## Persistência

O servidor cria as tabelas `discord_authorizations`, `discord_voice_rooms`, `discord_web_sessions`, `discord_oauth_states` e `discord_login_codes` na inicialização. Tokens OAuth armazenados são cifrados com AES-256-GCM; sessões, estados OAuth e códigos de login são armazenados como hashes SHA-256.
