import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelSelectMenuBuilder, ChannelType, LabelBuilder, ModalBuilder,
  RoleSelectMenuBuilder, SlashCommandBuilder as Slash, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle, UserSelectMenuBuilder,
} from 'discord.js';
import { MAX_AMOUNT } from '../config.js';
import { DEFAULTS, saveSettings, settings } from '../settings.js';
import { COLOR, EPHEMERAL, PERM, UserError, embed, josa, money, need } from '../lib/util.js';
import * as rp from '../rp/service.js';
import * as catalog from '../econ/catalog.js';
import { removeEntry, resetEntries } from '../econ/service.js';
import { report } from '../security/guard.js';
import { CATEGORIES, ECON_COMMANDS, ITEMS, conflict, parseList, parseNumber } from './schema.js';

const row = (...c) => new ActionRowBuilder().addComponents(c);
const button = (id, label, style = ButtonStyle.Secondary) => new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);

function show(item, value) {
  switch (item.type) {
    case 'toggle': return value ? '켜짐' : '꺼짐';
    case 'number': return `${value.toLocaleString('ko-KR')}${item.unit === 'LEVC' ? ' ' : ''}${item.unit}`;
    case 'channel': return value ? `<#${value}>` : '지정 안 함';
    case 'role': return value ? `<@&${value}>` : '지정 안 함';
    case 'list': return value.join(', ');
    case 'commands': return value.map((x) => `/${x}`).join(' ') || '없음';
    default: return value.slice(0, 20).map((id) => `<@${id}>`).join(' ') || '없음';
  }
}

const categoryMenu = (current) => row(new StringSelectMenuBuilder().setCustomId('set:cat').setPlaceholder('설정할 분야')
  .addOptions(Object.entries(CATEGORIES).map(([value, c]) => ({ label: c.label, value, default: value === current }))));

function view(guildId, cat, note) {
  if (CATEGORIES[cat].world) return worldView(guildId, note);
  const s = settings(guildId);
  const { label, items, kinds = [] } = CATEGORIES[cat];
  const lines = items.map((x) => `${x.label}: **${show(x, s[x.key])}**${x.owner ? ' (서버 주인 전용)' : ''}`);
  const plain = (x) => (['toggle', 'number', 'list', 'commands'].includes(x.type) ? `지금 ${show(x, s[x.key])}`.slice(0, 60) : '눌러서 고르기');
  return {
    embeds: [embed(`설정: ${label}`, [note, lines.join('\n'), ...kinds.map((k) => entryLines(guildId, k))].filter(Boolean).join('\n\n'))],
    components: [
      categoryMenu(cat),
      row(new StringSelectMenuBuilder().setCustomId('set:item').setPlaceholder('바꿀 항목')
        .addOptions(items.map((x) => ({ label: x.label, value: x.key, description: x.type === 'toggle' ? `${plain(x)}, 누르면 반대로 바뀝니다` : plain(x) })))),
      ...kinds.map((k) => entryMenu(guildId, k)),
      row(...kinds.map((k) => button(`set:cadd:${k}`, `${catalog.KINDS[k].label} 추가`, ButtonStyle.Primary)), button(`set:reset:${cat}`, kinds.length ? '수치만 기본값으로' : '이 분야 기본값으로'), ...kinds.map((k) => button(`set:creset:${k}`, `${catalog.KINDS[k].label} 목록 초기화`))),
    ],
  };
}

// ── 경제 항목 (직업, 의뢰, 도구, 종목, 업종, 거주지, 시설)
const catOf = (kind) => Object.keys(CATEGORIES).find((c) => CATEGORIES[c].kinds?.includes(kind));
const entryLines = (guildId, kind) => `**${catalog.KINDS[kind].label} 목록**\n${catalog.list(guildId, kind).map((x) => `${x.name}: ${catalog.KINDS[kind].line(x)}`).join('\n')}`;
const entryMenu = (guildId, kind) => row(new StringSelectMenuBuilder().setCustomId(`set:cpick:${kind}`).setPlaceholder(`${catalog.KINDS[kind].label} 수정/삭제`)
  .addOptions(catalog.list(guildId, kind).map((x) => ({ label: x.name, value: x.name, description: catalog.KINDS[kind].line(x).slice(0, 100) }))));

function entryModal(kind, item) {
  const { label, fields, nameMax = 24 } = catalog.KINDS[kind];
  return new ModalBuilder().setCustomId(`set:csave:${kind}:${item?.name ?? ''}`).setTitle(item ? `${item.name} 수정` : `${label} 추가`).addLabelComponents(
    field('name', '이름', item?.name, { max: nameMax }),
    ...fields.map((f) => field(f.id, f.label, item && f.show(item), { max: f.max, description: f.hint, long: f.long })),
  );
}
const cleaned = ({ users, paid }) => (users ? `\n쓰고 있던 ${users}명을 정리했습니다.${paid ? ` 돌려준 돈 ${money(paid)}` : ''}` : '');
const AFTER = {
  jobs: '이 직업을 가진 사람은 직업이 없어지고 경력은 남습니다.', errands: '더 이상 나오지 않습니다.', items: '가방에 있던 것은 지금 가격으로 돌려줍니다.',
  stocks: '가진 주식은 지금 가격으로 모두 팔아 돌려줍니다.', shops: '이 업종의 가게는 문을 닫고 투자금 전액을 돌려줍니다.', hideouts: '여기 살던 사람에게 집과 시설에 들인 돈을 모두 돌려줍니다.', rooms: '이 시설을 지은 사람에게 들인 돈을 모두 돌려줍니다.',
};

// ── 세계관
const KIND = {
  weapon: { label: '무기', rows: rp.weapons, a: ['atk', '공격력', 1, 1000], b: ['price', '가격 (LEVC)', 0, MAX_AMOUNT], save: rp.saveWeapon },
  location: { label: '지역', rows: rp.locations, a: ['danger', '위험도', 0, 1000], b: ['reward', '사냥 기본 보상 (LEVC)', 0, 1_000_000], save: rp.saveLocation },
};
const PAGE = 25;

function worldView(guildId, note) {
  const menus = Object.entries(KIND).map(([kind, k]) => {
    const rows = k.rows(guildId);
    return row(new StringSelectMenuBuilder().setCustomId(`set:pick:${kind}`)
      .setPlaceholder(`${k.label} 수정/삭제${rows.length > PAGE ? ` (앞 ${PAGE}개, 나머지는 /세계관)` : ''}`)
      .addOptions(rows.slice(0, PAGE).map((r) => ({ label: r.name, value: r.name, description: `${k.a[1]} ${r[k.a[0]]}, ${k.b[1]} ${r[k.b[0]].toLocaleString('ko-KR')}${r.starter ? ', 시작용' : ''}`.slice(0, 100) }))));
  });
  const list = (kind) => KIND[kind].rows(guildId).slice(0, PAGE).map((r) => `**${r.name}** ${r[KIND[kind].a[0]]} / ${r[KIND[kind].b[0]].toLocaleString('ko-KR')}${r.starter ? ' · 시작용' : ''}`).join('\n');
  return {
    embeds: [embed('설정: 세계관', `${note ? `${note}\n\n` : ''}무기 (공격력 / 가격)\n${list('weapon')}\n\n지역 (위험도 / 보상)\n${list('location')}`)],
    components: [categoryMenu('world'), ...menus, row(button('set:add:weapon', '무기 추가', ButtonStyle.Primary), button('set:add:location', '지역 추가', ButtonStyle.Primary), button('set:lore', '라시안컷 불러오기'))],
  };
}

const field = (id, label, value, { max = 12, description, long } = {}) => {
  const input = new TextInputBuilder().setCustomId(id).setStyle(long ? TextInputStyle.Paragraph : TextInputStyle.Short).setRequired(true).setMaxLength(max);
  if (value != null && value !== '') input.setValue(String(value));
  const wrapped = new LabelBuilder().setLabel(label).setTextInputComponent(input);
  return description ? wrapped.setDescription(description) : wrapped;
};

function worldModal(kind, item) {
  const k = KIND[kind];
  const range = ([, , min, max]) => `${min.toLocaleString('ko-KR')}에서 ${max.toLocaleString('ko-KR')}`;
  const modal = new ModalBuilder().setCustomId(`set:world:${kind}:${item?.name ?? ''}`).setTitle(item ? `${item.name} 수정` : `${k.label} 추가`);
  if (!item) modal.addLabelComponents(field('name', '이름', '', { max: 24 }));
  return modal.addLabelComponents(
    field('a', k.a[1], item?.[k.a[0]], { description: range(k.a) }),
    field('b', k.b[1], item?.[k.b[0]], { description: range(k.b) }),
    field('starter', '시작용', item ? (item.starter ? '예' : '아니오') : '아니오', { max: 3, description: '캐릭터를 만들 때 고를 수 있으면 예, 아니면 아니오' }),
    field('descr', '설명', item?.descr, { max: 150 }),
  );
}

const pickedItem = (guildId, kind, name) => {
  const item = KIND[kind].rows(guildId).find((r) => r.name === name);
  if (!item) throw new UserError('이미 삭제된 항목입니다.');
  return item;
};

// ── 저장
function guardOwner(i, item) {
  if (item.owner && i.user.id !== i.guild.ownerId) throw new UserError(`${josa(item.label, '은')} 서버 주인만 바꿀 수 있습니다.`);
}

async function apply(i, item, value) {
  guardOwner(i, item);
  const patch = { [item.key]: value };
  const problem = conflict({ ...settings(i.guildId), ...patch });
  if (problem) throw new UserError(problem);
  const before = show(item, settings(i.guildId)[item.key]);
  saveSettings(i.guildId, patch);
  const text = `${item.label}: ${before} → **${show(item, value)}**`;
  await i.update(view(i.guildId, item.cat, text));
  await report(i.guild, '설정 변경', `${text}\n담당: <@${i.user.id}>`);
}

const find = (key) => {
  const item = ITEMS.get(key);
  if (!item) throw new UserError('없는 설정입니다. `/설정`을 다시 열어 주세요.');
  return item;
};

const actions = {
  cat: (i) => i.update(view(i.guildId, i.values[0])),
  back: (i, cat) => i.update(view(i.guildId, cat)),
  item(i) {
    const item = find(i.values[0]);
    guardOwner(i, item);
    const value = settings(i.guildId)[item.key];
    if (item.type === 'toggle') return apply(i, item, !value);
    if (item.type === 'number') {
      return i.showModal(new ModalBuilder().setCustomId(`set:num:${item.key}`).setTitle(item.label.slice(0, 45)).addLabelComponents(
        field('value', `새 값${item.unit ? ` (${item.unit})` : ''}`, value, { description: `${item.min.toLocaleString('ko-KR')}에서 ${item.max.toLocaleString('ko-KR')}` })));
    }
    if (item.type === 'list') {
      return i.showModal(new ModalBuilder().setCustomId(`set:num:${item.key}`).setTitle(item.label).addLabelComponents(
        field('value', '낮은 직급부터 쉼표로 나눠 적기', value.join(', '), { max: 140, description: '12자 이하로 1개에서 10개까지' })));
    }
    const id = `set:choose:${item.key}`;
    const menu = item.type === 'commands'
      ? new StringSelectMenuBuilder().setCustomId(id).setMinValues(0).setMaxValues(ECON_COMMANDS.length).setPlaceholder('끌 명령어')
        .addOptions(ECON_COMMANDS.map((x) => ({ label: `/${x}`, value: x, default: value.includes(x) })))
      : item.type === 'channel'
      ? new ChannelSelectMenuBuilder().setCustomId(id).setChannelTypes(ChannelType.GuildText).setDefaultChannels(value ? [value] : [])
      : item.type === 'role'
        ? new RoleSelectMenuBuilder().setCustomId(id).setDefaultRoles(value ? [value] : [])
        : new UserSelectMenuBuilder().setCustomId(id).setMaxValues(25).setDefaultUsers(value.slice(0, 25));
    return i.update({
      embeds: [embed(`설정: ${item.label}`, item.type === 'commands' ? '이 서버에서 쓰지 못하게 할 명령어를 모두 고르세요. 고르지 않은 명령어는 켜집니다.' : item.type === 'users' ? '자동 보안에서 제외할 유저와 봇을 모두 고르세요. 고른 사람만 남습니다.' : `지금: ${show(item, value)}`)],
      components: [row(menu), row(button(`set:clear:${item.key}`, '비우기'), button(`set:back:${item.cat}`, '돌아가기'))],
    });
  },
  num(i, key) {
    const item = find(key);
    const { value, error } = (item.type === 'list' ? parseList : parseNumber)(item, i.fields.getTextInputValue('value'));
    if (error) throw new UserError(error);
    return apply(i, item, value);
  },
  choose(i, key) {
    const item = find(key);
    if (item.type === 'channel') {
      const channel = i.guild.channels.cache.get(i.values[0]);
      if (!channel?.permissionsFor(i.guild.members.me).has([PERM.ViewChannel, PERM.SendMessages, PERM.EmbedLinks])) throw new UserError('봇이 그 채널에 글을 쓸 수 없습니다. 채널 권한을 먼저 확인해 주세요.');
    }
    return apply(i, item, ['users', 'commands'].includes(item.type) ? [...i.values] : i.values[0]);
  },
  clear(i, key) {
    const item = find(key);
    return apply(i, item, ['users', 'commands'].includes(item.type) ? [] : null);
  },
  reset: (i, cat) => i.update({
    embeds: [embed(`${CATEGORIES[cat].label} 설정을 기본값으로 되돌릴까요?`, `항목 ${CATEGORIES[cat].items.length}개가 모두 처음 값으로 바뀝니다.`, COLOR.danger)],
    components: [row(button(`set:resetok:${cat}`, '기본값으로 되돌리기', ButtonStyle.Danger), button(`set:back:${cat}`, '돌아가기'))],
  }),
  async resetok(i, cat) {
    const { items, label } = CATEGORIES[cat];
    items.forEach((x) => guardOwner(i, x));
    saveSettings(i.guildId, structuredClone(Object.fromEntries(items.map((x) => [x.key, DEFAULTS[x.key]]))));
    await i.update(view(i.guildId, cat, '기본값으로 되돌렸습니다.'));
    await report(i.guild, '설정 초기화', `${label}\n담당: <@${i.user.id}>`);
  },
  lore: (i) => i.update({
    embeds: [embed('라시안컷 세계관을 불러올까요?', '없는 무기와 지역을 추가하고, 예전 임시 세계관(녹슨 검, 기관실 등)은 지웁니다.\n직접 만든 항목은 그대로 둡니다. 캐릭터가 쓰는 예전 항목도 남기되 시작용에서만 뺍니다.')],
    components: [row(button('set:loreok', '불러오기', ButtonStyle.Primary), button('set:back:world', '돌아가기'))],
  }),
  loreok(i) {
    const { added, removed, kept } = rp.importWorld(i.guildId);
    return i.update(view(i.guildId, 'world', `추가 ${added}개, 삭제 ${removed}개${kept.length ? `\n사용 중이라 남긴 항목: ${kept.join(', ')}` : ''}`));
  },
  cadd: (i, kind) => i.showModal(entryModal(kind)),
  cpick(i, kind) {
    const item = catalog.pick(i.guildId, kind, i.values[0]);
    const text = catalog.KINDS[kind].fields.map((f) => `**${f.label}**\n${f.show(item)}`).join('\n');
    return i.update({
      embeds: [embed(item.name, text)],
      components: [row(button(`set:cedit:${kind}:${item.name}`, '수정', ButtonStyle.Primary), button(`set:cdel:${kind}:${item.name}`, '삭제', ButtonStyle.Danger), button(`set:back:${catOf(kind)}`, '돌아가기'))],
    });
  },
  cedit: (i, kind, name) => i.showModal(entryModal(kind, catalog.pick(i.guildId, kind, name))),
  async csave(i, kind, original) {
    const item = catalog.parse(kind, (id) => i.fields.getTextInputValue(id));
    if (kind === 'items' && rp.weapons(i.guildId).some((w) => w.name === item.name)) throw new UserError('같은 이름의 무기가 있습니다.');
    catalog.save(i.guildId, kind, original, item);
    await i.update(view(i.guildId, catOf(kind), `**${item.name}** 저장`));
    await report(i.guild, '경제 항목 변경', `${catalog.KINDS[kind].label} ${original || '추가'} → ${item.name}: ${catalog.KINDS[kind].line(item)}\n담당: <@${i.user.id}>`);
  },
  cdel: (i, kind, name) => i.update({
    embeds: [embed(`${name} 삭제`, `삭제할까요? ${AFTER[kind]}`, COLOR.danger)],
    components: [row(button(`set:cdelok:${kind}:${name}`, '삭제', ButtonStyle.Danger), button(`set:back:${catOf(kind)}`, '돌아가기'))],
  }),
  async cdelok(i, kind, name) {
    const text = `**${name}** 삭제${cleaned(removeEntry(i.guildId, kind, name))}`;
    await i.update(view(i.guildId, catOf(kind), text));
    await report(i.guild, '경제 항목 삭제', `${text}\n담당: <@${i.user.id}>`);
  },
  creset: (i, kind) => i.update({
    embeds: [embed(`${catalog.KINDS[kind].label} 목록을 처음으로 되돌릴까요?`, `수정한 항목은 처음 값으로 돌아가고 지운 기본 항목은 다시 생깁니다.\n직접 추가했거나 이름을 바꾼 항목은 삭제됩니다. ${AFTER[kind]}`, COLOR.danger)],
    components: [row(button(`set:cresetok:${kind}`, '목록 초기화', ButtonStyle.Danger), button(`set:back:${catOf(kind)}`, '돌아가기'))],
  }),
  async cresetok(i, kind) {
    const text = `${catalog.KINDS[kind].label} 목록을 처음으로 되돌렸습니다.${cleaned(resetEntries(i.guildId, kind))}`;
    await i.update(view(i.guildId, catOf(kind), text));
    await report(i.guild, '경제 항목 초기화', `${text}\n담당: <@${i.user.id}>`);
  },
  add: (i, kind) => i.showModal(worldModal(kind)),
  pick(i, kind) {
    const item = pickedItem(i.guildId, kind, i.values[0]);
    return i.update({
      embeds: [embed(item.name, `${item.descr}\n\n${KIND[kind].a[1]} ${item[KIND[kind].a[0]]}\n${KIND[kind].b[1]} ${item[KIND[kind].b[0]].toLocaleString('ko-KR')}\n시작용 ${item.starter ? '예' : '아니오'}`)],
      components: [row(button(`set:edit:${kind}:${item.name}`, '수정', ButtonStyle.Primary), button(`set:del:${kind}:${item.name}`, '삭제', ButtonStyle.Danger), button('set:back:world', '돌아가기'))],
    });
  },
  edit: (i, kind, name) => i.showModal(worldModal(kind, pickedItem(i.guildId, kind, name))),
  del(i, kind, name) {
    rp.removeWorldItem(i.guildId, kind, name);
    return i.update(view(i.guildId, 'world', `**${name}** 삭제`));
  },
  world(i, kind, original) {
    const k = KIND[kind];
    const get = (id) => i.fields.getTextInputValue(id).trim();
    const name = original || get('name');
    if (!name) throw new UserError('이름을 입력해 주세요.');
    const rows = k.rows(i.guildId);
    if (!original && rows.some((r) => r.name === name)) throw new UserError('같은 이름이 이미 있습니다. 목록에서 골라 수정해 주세요.');
    const item = { name, descr: get('descr') };
    for (const [id, [key, label, min, max]] of [['a', k.a], ['b', k.b]]) {
      const { value, error } = parseNumber({ label, min, max }, get(id));
      if (error) throw new UserError(error);
      item[key] = value;
    }
    const yes = { 예: true, 네: true, 아니오: false, 아니요: false }[get('starter')];
    if (yes === undefined) throw new UserError('시작용에는 예 또는 아니오를 적어 주세요.');
    if (!yes && !rows.some((r) => r.starter && r.name !== name)) throw new UserError('시작용이 최소 한 개는 있어야 합니다.');
    k.save(i.guildId, { ...item, starter: yes });
    return i.update(view(i.guildId, 'world', `**${name}** 저장`));
  },
};

const 설정 = {
  data: new Slash().setName('설정').setDescription('봇의 모든 기능을 한곳에서 설정합니다').setDefaultMemberPermissions(PERM.Administrator)
    .addStringOption((o) => o.setName('분야').setDescription('바로 열 분야').addChoices(Object.entries(CATEGORIES).map(([value, c]) => ({ name: c.label, value })))),
  permission: [PERM.Administrator, '관리자'],
  execute: (i) => i.reply({ ...view(i.guildId, i.options.getString('분야') ?? 'feature'), flags: EPHEMERAL }),
};

export const commands = [설정];
export const buttons = {
  set(i, action, ...args) {
    need(i, PERM.Administrator, '관리자'); // 화면을 연 뒤 권한을 잃었을 수 있다
    // 무기 이름에 콜론이 들어갈 수 있어 뒤쪽은 다시 합친다
    if (Object.hasOwn(actions, action)) return actions[action](i, args[0], args.slice(1).join(':'));
    return undefined;
  },
};
