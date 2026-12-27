import * as rp from './rp/commands.js';
import * as econ from './econ/commands.js';
import * as security from './security/commands.js';
import * as music from './music/commands.js';
import * as contest from './contest/commands.js';
import * as panel from './panel/commands.js';
import * as help from './help.js';
import { InteractionContextType } from 'discord.js';
import { settings } from './settings.js';
import { COLOR, EPHEMERAL, UserError, embed, need } from './lib/util.js';

const modules = [rp, econ, security, music, contest, panel, help];
// 기능을 끄면 그 모듈의 명령과 버튼이 함께 멈춘다. 보안과 설정은 끌 수 없다
const FEATURES = new Map([[rp, 'featRp'], [econ, 'featRp'], [music, 'featMusic'], [contest, 'featContest']]);
const featureOf = new Map(modules.flatMap((m) => [...m.commands, ...Object.values(m.buttons ?? {})].map((x) => [x, FEATURES.get(m)])));
export const commands = new Map(modules.flatMap((m) => m.commands).map((c) => [c.data.name, c]));
export const buttons = Object.assign({}, ...modules.map((m) => m.buttons ?? {}));
export const commandJson = () => [...commands.values()].map((c) => c.data.setContexts(InteractionContextType.Guild).toJSON());

function allowed(i, target) {
  const s = settings(i.guildId);
  const feature = featureOf.get(target);
  if (feature && !s[feature]) throw new UserError('이 서버에서는 꺼져 있는 기능입니다.');
  if (target.data && s.offCommands.includes(target.data.name)) throw new UserError('이 서버에서는 꺼져 있는 명령어입니다.');
  if (target.rpOnly && s.rpChannel && ![i.channelId, i.channel?.parentId].includes(s.rpChannel)) throw new UserError(`<#${s.rpChannel}>에서만 쓸 수 있습니다.`);
}

export async function dispatch(i) {
  try {
    if (!i.inCachedGuild()) return;
    if (i.isAutocomplete()) return await commands.get(i.commandName)?.autocomplete?.(i);
    if (i.isChatInputCommand()) {
      const command = commands.get(i.commandName);
      if (!command) return;
      allowed(i, command);
      if (command.permission) need(i, ...command.permission);
      await command.execute(i);
    } else if (i.isMessageComponent() || i.isModalSubmit()) {
      const [name, ...args] = i.customId.split(':');
      if (!Object.hasOwn(buttons, name)) return;
      allowed(i, buttons[name]);
      await buttons[name](i, ...args);
    }
  } catch (error) {
    await fail(i, error);
  }
}

async function fail(i, error) {
  const known = error instanceof UserError;
  if (i.isAutocomplete()) {
    if (!known) console.error('[자동완성]', error);
    if (!i.responded) await i.respond([]).catch(() => {});
    return;
  }
  if (!known) console.error(`[명령] ${i.commandName ?? i.customId}`, error);
  const payload = { embeds: [embed('안내', known ? error.message : '처리하지 못했습니다. 잠시 후 다시 시도해 주세요.', COLOR.danger)] };
  const send = i.deferred && !i.replied ? i.editReply(payload) : i.replied ? i.followUp({ ...payload, flags: EPHEMERAL }) : i.reply({ ...payload, flags: EPHEMERAL });
  await send.catch((e) => console.error('[명령] 오류 안내 실패', e.message));
}
