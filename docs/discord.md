# Integração Discord no Desktop

## Fluxo

1. O app Desktop abre o OAuth2 no navegador e solicita somente `identify`. O retorno por `telinha://` guarda uma sessão de identidade no app.
2. O Rust consulta o canal atual pelo Discord Local RPC (`GET_SELECTED_VOICE_CHANNEL`). O app envia `guild_id` e `channel_id` junto da sessão OAuth ao servidor de sinalização.
3. O servidor valida a sessão, cria ou reutiliza o código da sala associado a `guild_id + channel_id` em `discord_voice_rooms` e restringe a entrada a clientes Desktop que reportam o mesmo vínculo.
4. Ao sair da call ou perder o IPC, o app espera 10 segundos antes de encerrar a sala e voltar à bandeja + Pet. O cliente Rust tenta reconectar ao IPC a cada 5 segundos.
5. O Rich Presence anuncia a transmissão no perfil Discord. O Pet dos participantes na mesma sala recebe alerta via sinalização. O servidor de sinalização não inicia um Discord Gateway nem publica mensagens em canais.

O estado de voz vem do IPC local do Discord no Desktop; o servidor confia nesse reporte após validar a sessão OAuth. Clientes Web não podem entrar nas salas restritas associadas ao Discord.

## Configuração do servidor

Configure no serviço de sinalização (Render), nunca no frontend:

- `DATABASE_URL`: PostgreSQL para persistir sessões e vínculos de canais.
- `DISCORD_TOKEN_ENCRYPTION_KEY`: chave base64 de 32 bytes para AES-256-GCM.
- `DISCORD_CLIENT_ID`: Application ID do app Discord.
- `DISCORD_CLIENT_SECRET`: segredo OAuth do app.
- `DISCORD_REDIRECT_URI`: callback OAuth exato, por exemplo `https://SEU-SERVICO.onrender.com/discord/callback`.
- `PUBLIC_WEB_URL`: origem HTTPS usada na conta OAuth, por exemplo `https://telinha-do-botecao.vercel.app`.

Cadastre a mesma `DISCORD_REDIRECT_URI` em OAuth2 Redirects no Discord Developer Portal. Gere a chave localmente:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
```

Não versionar nem compartilhar `DATABASE_URL`, `DISCORD_CLIENT_SECRET` ou `DISCORD_TOKEN_ENCRYPTION_KEY`.

## Acesso ao Local RPC

O cliente solicita `GET_SELECTED_VOICE_CHANNEL` pelo IPC local. O Discord pode restringir comandos RPC conforme a aprovação/allowlist da aplicação; confirme que o Application ID usado pelo Desktop tem acesso a essa API e valide a resposta no cliente Discord alvo. Sem acesso, o Pet não consegue vincular a call automaticamente.

## Bot de release

O processo do servidor não usa bot, `discord.js`, gateway, comando `/telinha` ou anúncios de live. O bot existe somente no workflow/script de release notes, com `DISCORD_BOT_TOKEN` configurado como segredo de CI e permissões mínimas no canal de releases.

## Persistência

O servidor cria as tabelas `discord_authorizations`, `discord_voice_rooms`, `discord_web_sessions`, `discord_oauth_states` e `discord_login_codes` na inicialização. Tokens OAuth armazenados são cifrados com AES-256-GCM; sessões, estados OAuth e códigos de login são armazenados como hashes SHA-256.
