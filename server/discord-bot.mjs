import { formatInviteKey } from './discord-invites.mjs';
import { discordEntryUrls, ensureVoiceRoom, normalizeHttpsOrigin, restoreVoiceRoom } from './discord-rooms.mjs';

const KEY_BUTTON_PREFIX = 'telinha-key:';

export async function startDiscordBot({ rooms, holdEmptyRoom, store, onVoiceMembership, invites }) {
  const token = process.env.DISCORD_BOT_TOKEN?.trim();
  const clientId = process.env.DISCORD_CLIENT_ID?.trim();
  if (!token || !clientId) {
    console.log('[discord] bot desligado (sem DISCORD_BOT_TOKEN ou DISCORD_CLIENT_ID)');
    return null;
  }

  const discord = await import('discord.js');
  const { Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = discord;
  const command = new SlashCommandBuilder()
    .setName('telinha')
    .setDescription('Criar ou abrir a Telinha vinculada a este canal de voz');

  const rest = new REST({ version: '10' }).setToken(token);
  await rest.put(Routes.applicationCommands(clientId), { body: [command.toJSON()] });

  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
  });

  const voiceMembers = new Map();
  function updateMember(memberId, guildId, channelId) {
    if (channelId) voiceMembers.set(memberId, { guildId, channelId });
    else voiceMembers.delete(memberId);
    onVoiceMembership?.(memberId, channelId ? { guildId, channelId } : null);
  }

  /** Sala vinculada ao canal de voz: restaura a salva, cria se faltar e grava o vínculo. */
  async function ensureRoomForChannel(guildId, voiceChannelId) {
    const persistedCode = await store.getVoiceRoom(guildId, voiceChannelId);
    const restored = persistedCode ? restoreVoiceRoom(rooms, persistedCode, voiceChannelId, guildId) : null;
    const ensured = restored ? { room: restored, created: false } : ensureVoiceRoom(rooms, voiceChannelId, guildId);
    if (ensured.created) holdEmptyRoom?.(ensured.room);
    await store.saveVoiceRoom(guildId, voiceChannelId, ensured.room.code);
    return ensured;
  }

  client.on('voiceStateUpdate', (oldState, newState) => {
    const memberId = newState.id || oldState.id;
    const guildId = newState.guild?.id || oldState.guild?.id;
    if (!memberId || !guildId) return;
    console.log(`[discord] voz ${newState.channelId ? 'mudou de canal' : 'saiu do canal'}`);
    updateMember(memberId, guildId, newState.channelId);
  });

  // "Copiar chave": o Discord não escreve na área de transferência; a chave vai num bloco de código
  // (com botão de copiar) só para quem está mesmo no canal de voz da sala.
  client.on('interactionCreate', async (interaction) => {
    if (!interaction.isButton?.() || !interaction.customId.startsWith(KEY_BUTTON_PREFIX)) return;
    try {
      const roomCode = interaction.customId.slice(KEY_BUTTON_PREFIX.length);
      const room = rooms.get(roomCode);
      const membership = voiceMembers.get(interaction.user.id);
      if (!room || !invites || !membership || membership.guildId !== room.guildId || membership.channelId !== room.voiceChannelId) {
        await interaction.reply({ content: 'Entre no canal de voz desta sala para pegar a chave.', ephemeral: true });
        return;
      }
      const key = formatInviteKey(invites.create(room.code));
      await interaction.reply({
        content: `Copie a chave abaixo (vale 30 min) e abra o Telinha: ele reconhece a chave e pergunta se você quer entrar.\n\`\`\`\n${key}\n\`\`\``,
        ephemeral: true,
      });
    } catch (error) {
      console.error('[discord] botão de chave falhou:', error.message);
    }
  });

  client.on('interactionCreate', async (interaction) => {
    if (!interaction.isChatInputCommand() || interaction.commandName !== 'telinha') return;
    try {
      const voiceChannelId = interaction.guild?.voiceStates?.cache?.get(interaction.user.id)?.channelId
        || interaction.member?.voice?.channelId;
      if (!voiceChannelId || !interaction.guildId) {
        await interaction.reply({ content: 'Entre em um canal de voz e use /telinha novamente.', ephemeral: true });
        return;
      }

      updateMember(interaction.user.id, interaction.guildId, voiceChannelId);
      const { room, created } = await ensureRoomForChannel(interaction.guildId, voiceChannelId);

      const redirectFromCallback = normalizeHttpsOrigin(process.env.DISCORD_REDIRECT_URI);
      const links = discordEntryUrls({
        origin: process.env.PUBLIC_WEB_URL,
        redirectOrigin: process.env.PUBLIC_APP_REDIRECT_URL || process.env.RENDER_EXTERNAL_URL || redirectFromCallback,
        code: room.code,
      });
      const browserUrl = links.browser;
      const desktopUrl = links.desktop;
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setLabel('Entrar pelo navegador').setStyle(ButtonStyle.Link).setURL(browserUrl),
        new ButtonBuilder().setLabel('Abrir aplicativo').setStyle(ButtonStyle.Link).setURL(desktopUrl),
        ...(invites ? [new ButtonBuilder().setLabel('Copiar chave').setStyle(ButtonStyle.Secondary).setCustomId(`${KEY_BUTTON_PREFIX}${room.code}`)] : []),
      );
      await interaction.reply({
        content: `Sala vinculada ao canal **${interaction.guild.channels.cache.get(voiceChannelId)?.name || 'voz'}**. Quem tem o app com o modo "Seguir o Discord" ligado entra sozinho; os demais usam os botões. Cada pessoa autoriza o Discord uma vez; a entrada só funciona enquanto estiver neste canal. ${created ? '' : 'Reutilizando a sala existente.'}`,
        components: [row],
      });
    } catch (error) {
      console.error('[discord] comando /telinha falhou:', error.message);
      if (interaction.isRepliable() && !interaction.replied) {
        await interaction.reply({ content: 'Não foi possível abrir a Telinha agora.', ephemeral: true }).catch(() => {});
      }
    }
  });

  client.on('error', (error) => console.error('[discord] client error:', error.message));
  await client.login(token);
  for (const guild of client.guilds.cache.values()) {
    await guild.voiceStates.fetch().catch(() => {});
    for (const state of guild.voiceStates.cache.values()) {
      if (state.channelId && state.member?.user?.id) updateMember(state.member.user.id, guild.id, state.channelId);
    }
  }

  return {
    ensureRoomForChannel,
    /** Canal de voz atual da pessoa segundo o gateway, ou null. */
    getUserVoice(discordUserId) {
      return voiceMembers.get(discordUserId) || null;
    },
    getVoiceMembership(discordUserId, roomCode) {
      const room = rooms.get(roomCode);
      const membership = voiceMembers.get(discordUserId);
      if (!room || !membership || membership.guildId !== room.guildId || membership.channelId !== room.voiceChannelId) {
        return { allowed: false };
      }
      return { allowed: true, guildId: room.guildId, voiceChannelId: room.voiceChannelId };
    },
  };
}
