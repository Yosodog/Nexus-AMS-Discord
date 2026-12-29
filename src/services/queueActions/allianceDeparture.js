import { isDiscordSnowflake } from '../../utils/boundaryValidators.js';
import {
  buildEmbed,
  escapeMarkdown,
  formatMoney,
  formatResources,
  markdownLink,
  safeUrl,
  truncate,
} from '../../utils/discordUi.js';

const MAX_LISTED_DEBTS = 5;

export const validate = (payload) => {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { valid: false, reason: 'invalid_payload' };
  }

  if (payload.channel_id === undefined || payload.channel_id === null) {
    return { valid: false, reason: 'missing_channel' };
  }

  if (typeof payload.channel_id !== 'string') {
    return { valid: false, reason: 'invalid_channel' };
  }

  const channelId = payload.channel_id.trim();
  if (!channelId) return { valid: false, reason: 'missing_channel' };

  if (!isDiscordSnowflake(channelId)) {
    return { valid: false, reason: 'invalid_channel' };
  }

  return { valid: true };
};

export const execute = async (command, context) => {
  const payload = command?.payload;
  const validation = validate(payload);

  if (!validation.valid) {
    context.logger.warn(
      validation.reason === 'missing_channel'
        ? 'ALLIANCE_DEPARTURE payload missing channel_id'
        : validation.reason === 'invalid_channel'
          ? 'ALLIANCE_DEPARTURE payload has invalid channel_id'
          : 'ALLIANCE_DEPARTURE payload is invalid',
      command?.id ?? 'unknown',
    );
    return { success: false, reason: validation.reason };
  }

  const channelId = payload.channel_id.trim();
  const channel = await context.resolveTextChannel(channelId);

  if (!channel) {
    context.logger.warn('ALLIANCE_DEPARTURE channel missing or inaccessible', {
      channelId,
      commandId: command?.id,
    });
    return { success: false, reason: 'channel_unavailable' };
  }

  const embed = buildAllianceDepartureEmbed(command);

  try {
    if (!context.canContinue()) return { success: false, reason: 'lease_lost' };
    await context.send(
      channel,
      command,
      'alliance-departure',
      { embeds: [embed] },
      'send ALLIANCE_DEPARTURE embed',
    );
    context.logger.info('Delivered ALLIANCE_DEPARTURE embed', {
      commandId: command?.id,
      channelId,
    });
    return { success: true };
  } catch (error) {
    context.logger.error(
      'Failed to send ALLIANCE_DEPARTURE embed to Discord',
      error?.message ?? error,
    );
    return { success: false, reason: 'discord_send_failed' };
  }
};

function buildAllianceDepartureEmbed(command) {
  const payload = command?.payload ?? {};
  const nation = payload.nation ?? {};
  const leftAt = parseDate(payload.left_at);
  const createdAt = parseDate(command?.created_at) ?? new Date();
  const timestamp = leftAt ?? createdAt;
  const nationLink = safeUrl(nation.links?.nation);
  const nationName = escapeMarkdown(nation.nation_name ?? 'Unknown nation');
  const leaderName = escapeMarkdown(nation.leader_name ?? 'Unknown leader');
  const previousAlliance = formatAlliance(payload.previous_alliance);

  // The scheduled check only knows when it noticed, not when the member actually left.
  const foundByCheck = payload.detected_by === 'scheduled_check';
  const descriptionLines = [
    `**${leaderName}** left ${previousAlliance ?? 'their alliance'}${
      leftAt && !foundByCheck ? ` ${formatDiscordTime(leftAt, 'R')}` : ''
    }.`,
  ];

  if (foundByCheck) {
    descriptionLines.push('Nexus missed the departure when it happened and found it in a routine check.');
  }

  if (payload.new_alliance) {
    descriptionLines.push(`Now in ${formatAlliance(payload.new_alliance)}.`);
  } else {
    descriptionLines.push('Now unaffiliated.');
  }

  if (nationLink) {
    descriptionLines.push('', markdownLink('Open nation profile', nationLink));
  }

  const embed = buildEmbed({
    title: `🏳️ Alliance Departure — ${nationName}`,
    color: 0xf59f00,
    description: descriptionLines.join('\n'),
    fields: buildDebtFields(payload.debts),
    url: nationLink,
  }).setTimestamp(timestamp);

  return embed;
}

/**
 * What the member still owes. Older Nexus releases send no `debts`, and `grants` is null when the
 * alliance does not ask for grants back, so each section only appears when Nexus reported it.
 */
function buildDebtFields(debts) {
  if (!debts || typeof debts !== 'object' || Array.isArray(debts)) return [];

  const fields = [];
  const { grants, loans } = debts;

  if (Array.isArray(grants)) {
    fields.push({ name: 'Grants to pay back', value: formatGrants(grants) });

    if (grants.length > 1) {
      fields.push({ name: 'Total to pay back', value: formatResources(debts.grant_total) });
    }
  }

  if (Array.isArray(loans)) {
    fields.push({ name: 'Active loans', value: formatLoans(loans, debts.loan_total) });
  }

  const reviewUrl = safeUrl(debts.review_url);
  if (reviewUrl && (grants?.length || loans?.length)) {
    fields.push({ name: 'Next step', value: markdownLink('Review in Nexus', reviewUrl) });
  }

  return fields;
}

function formatGrants(grants) {
  if (!grants.length) return 'None';

  return listWithOverflow(grants, (grant) => {
    const label = escapeMarkdown(truncate(grant?.label, 60, 'Grant'));
    const stayUntil = parseDate(grant?.stay_until);
    const amounts = formatResources(grant?.amounts, { multiline: false });

    return `**${label}**${stayUntil ? ` · had to stay until ${formatDiscordTime(stayUntil, 'D')}` : ''}\n${amounts}`;
  });
}

function formatLoans(loans, total) {
  if (!loans.length) return 'None';

  const list = listWithOverflow(loans, (loan) => {
    const missed = loan?.status === 'missed' ? ' · payment missed' : '';

    return `**Loan #${Number(loan?.id) || '?'}** · ${formatMoney(loan?.balance)} left${missed}`;
  });

  return loans.length > 1 ? `${list}\n**Total:** ${formatMoney(total)}` : list;
}

/** Keep whole entries inside Discord's 1024 character field limit and count what was left out. */
function listWithOverflow(items, format) {
  const lines = [];
  let length = 0;

  for (const item of items.slice(0, MAX_LISTED_DEBTS)) {
    const line = format(item);
    if (length + line.length > 900) break;
    lines.push(line);
    length += line.length + 1;
  }

  const hidden = items.length - lines.length;
  if (hidden > 0) lines.push(`…and ${hidden} more`);

  return lines.join('\n');
}

function formatAlliance(alliance) {
  if (!alliance || typeof alliance !== 'object') {
    return null;
  }

  return markdownLink(alliance.name ?? 'Unknown alliance', alliance.link ?? alliance.url);
}

function formatDiscordTime(date, style = 'R') {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    return 'Unknown time';
  }

  const seconds = Math.floor(date.getTime() / 1000);
  return `<t:${seconds}:${style}>`;
}

function parseDate(input) {
  if (!input) {
    return null;
  }

  const date = input instanceof Date ? input : new Date(input);
  return Number.isNaN(date.getTime()) ? null : date;
}
