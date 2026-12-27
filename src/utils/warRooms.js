import { isDiscordSnowflake } from './boundaryValidators.js';

/**
 * Rename (idempotent), archive, and lock a war-room Discord thread.
 * If the thread is already archived/locked, operation is treated as success.
 * @param {object} options
 * @param {import('discord.js').Client} options.client
 * @param {import('../services/Logger.js').Logger} options.logger
 * @param {string} options.channelId
 * @param {string} options.guildId configured Discord guild id
 * @param {string} [options.titlePrefix='[Archived] ']
 * @param {boolean} [options.lock=true]
 * @param {string} [options.reason='War room archive']
 * @param {object} [options.logContext={}]
 * @returns {Promise<{ success: boolean, reason?: string, channelId?: string }>}
 */
export const archiveWarRoom = async ({
  client,
  logger,
  channelId,
  guildId,
  titlePrefix = '[Archived] ',
  lock = true,
  reason = 'War room archive',
  logContext = {},
}) => {
  const normalizedChannelId = typeof channelId === 'string' ? channelId.trim() : '';
  const normalizedGuildId = typeof guildId === 'string' ? guildId.trim() : '';
  const prefix = typeof titlePrefix === 'string'
    ? titlePrefix.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').slice(0, 50)
    : '[Archived] ';

  if (!isDiscordSnowflake(normalizedChannelId)) {
    logger.warn('Cannot archive war room without a channel id', logContext);
    return {
      success: false,
      reason: channelId === undefined || channelId === null || channelId === ''
        ? 'missing_channel'
        : 'invalid_channel_id',
    };
  }

  if (!isDiscordSnowflake(normalizedGuildId)) {
    logger.warn('Cannot archive war room without a valid guild id', logContext);
    return { success: false, reason: 'invalid_guild_id' };
  }

  let channel = client.channels.cache.get(normalizedChannelId) ?? null;

  if (!channel) {
    try {
      channel = await client.channels.fetch(normalizedChannelId);
    } catch (error) {
      logger.warn('Unable to fetch war room channel', {
        ...logContext,
        channelId: normalizedChannelId,
        errorMessage: error?.message ?? String(error),
      });
      return { success: false, reason: 'channel_unavailable' };
    }
  }

  if (!channel?.isThread?.()) {
    logger.warn('War room archive target is not a thread', {
      ...logContext,
      channelId: normalizedChannelId,
      type: channel?.type ?? 'unknown',
    });
    return { success: false, reason: 'not_thread' };
  }

  if (`${channel.guildId ?? channel.guild?.id ?? ''}` !== normalizedGuildId) {
    logger.warn('War room archive target belongs to another guild', {
      ...logContext,
      channelId: normalizedChannelId,
      guildId: channel.guildId ?? channel.guild?.id ?? null,
    });
    return { success: false, reason: 'wrong_guild' };
  }

  const currentName = typeof channel.name === 'string' ? channel.name : '';
  const alreadyPrefixed = prefix && currentName.startsWith(prefix);

  try {
    if (!alreadyPrefixed && prefix) {
      const maxNameLength = 100;
      const nextName = `${prefix}${currentName}`.slice(0, maxNameLength);
      await channel.setName(nextName, reason);
    }

    if (!channel.archived) {
      await channel.setArchived(true, reason);
    }

    if (lock && !channel.locked) {
      await channel.setLocked(true, reason);
    }
  } catch (error) {
    logger.error('Failed to archive/lock war room thread', {
      ...logContext,
      channelId: normalizedChannelId,
      errorMessage: error?.message ?? String(error),
    });
    return { success: false, reason: 'discord_archive_failed' };
  }

  logger.info('Archived war room thread', {
    ...logContext,
    channelId: normalizedChannelId,
    alreadyPrefixed,
    alreadyArchived: channel.archived === true,
    alreadyLocked: channel.locked === true,
  });

  return { success: true, channelId: normalizedChannelId };
};
