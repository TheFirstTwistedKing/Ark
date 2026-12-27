import {
  ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, SlashCommandBuilder as Slash,
} from 'discord.js';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { MAX_AMOUNT } from '../config.js';
import { settings } from '../settings.js';
import { characterCard } from '../lib/cards.js';
import { COLOR, EPHEMERAL, PERM, UserError, embed, escapeMd, fitRows, josa, money, stamp, suggest } from '../lib/util.js';
import { photoPath, removePhoto, savePhoto } from './photos.js';
import * as rp from './service.js';
import { find, list } from '../econ/catalog.js';
import { buyItem } from '../econ/service.js';

const LORE = JSON.parse(readFileSync(new URL('./lore.json', import.meta.url), 'utf8'));
const races = rp.RACES.map((name) => ({ name, value: name }));
const ids = (i) => [i.guildId, i.user.id];
const amountOption = (o) => o.setName('금액').setDescription('LEVC 금액').setMinValue(1).setMaxValue(MAX_AMOUNT).setRequired(true);
const starters = (rows) => rows.filter((r) => r.starter);
const pick = (rows, note) => rows.map((r) => ({ name: note ? `${r.name} (${note(r)})` : r.name, value: r.name }));

async function card(c) {
  const png = await characterCard({ ...c, balance: rp.wallet(c.guild, c.user).balance, photo: photoPath(c.photo) });
  return new AttachmentBuilder(png, { name: 'character.png', description: `${c.name}, ${c.race}, 레벨 ${c.level}, ${c.rank}, 무기 ${c.weapon}, 위치 ${c.location}` });
}

const 캐릭터 = {
  data: new Slash().setName('캐릭터').setDescription('캐릭터를 만들고 꾸밉니다')
    .addSubcommand((s) => s.setName('생성').setDescription('새 캐릭터를 만듭니다')
      .addStringOption((o) => o.setName('이름').setDescription('캐릭터 이름').setMaxLength(24).setRequired(true))
      .addStringOption((o) => o.setName('무기').setDescription('시작 무기').setAutocomplete(true).setRequired(true))
      .addStringOption((o) => o.setName('시작지점').setDescription('시작 지점').setAutocomplete(true).setRequired(true))
      .addStringOption((o) => o.setName('종족').setDescription('종족 (비우면 인간)').addChoices(races))
      .addAttachmentOption((o) => o.setName('사진').setDescription('캐릭터 사진 (8MB 이하)'))
      .addStringOption((o) => o.setName('나이').setDescription('나이').setMaxLength(20))
      .addStringOption((o) => o.setName('소개').setDescription('캐릭터 소개').setMaxLength(300)))
    .addSubcommand((s) => s.setName('보기').setDescription('캐릭터 카드를 봅니다')
      .addUserOption((o) => o.setName('유저').setDescription('볼 사람 (비우면 나)')))
    .addSubcommand((s) => s.setName('수정').setDescription('입력한 항목만 바꿉니다')
      .addStringOption((o) => o.setName('이름').setDescription('새 이름').setMaxLength(24))
      .addStringOption((o) => o.setName('종족').setDescription('새 종족').addChoices(races))
      .addAttachmentOption((o) => o.setName('사진').setDescription('새 사진 (8MB 이하)'))
      .addStringOption((o) => o.setName('나이').setDescription('새 나이').setMaxLength(20))
      .addStringOption((o) => o.setName('소개').setDescription('새 소개').setMaxLength(300)))
    .addSubcommand((s) => s.setName('삭제').setDescription('캐릭터와 가진 무기를 모두 지웁니다')),
  autocomplete(i) {
    const field = i.options.getFocused(true).name;
    return field === '무기'
      ? suggest(i, pick(starters(rp.weapons(i.guildId)), (w) => `공격 ${w.atk}`))
      : suggest(i, pick(starters(rp.locations(i.guildId)), (l) => `위험 ${l.danger}`));
  },
  async execute(i) {
    const sub = i.options.getSubcommand();
    const opt = (n) => i.options.getString(n)?.trim() || null;
    if (sub === '삭제') {
      const c = rp.character(...ids(i));
      return i.reply({
        embeds: [embed('캐릭터를 삭제할까요?', `**${escapeMd(c.name)}**의 레벨과 무기가 모두 사라지며 되돌릴 수 없습니다. LEVC는 남습니다.`, COLOR.danger)],
        components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('chardel').setLabel('캐릭터 삭제').setStyle(ButtonStyle.Danger))],
        flags: EPHEMERAL,
      });
    }
    if (sub === '보기') {
      const user = i.options.getUser('유저') ?? i.user;
      const c = rp.character(i.guildId, user.id, user.id !== i.user.id);
      await i.deferReply();
      return i.editReply({ files: [await card(c)] });
    }
    const patch = { name: opt('이름'), race: opt('종족'), age: opt('나이'), bio: opt('소개') };
    const file = i.options.getAttachment('사진');
    if (sub === '생성') {
      if (!patch.name) throw new UserError('이름을 입력해 주세요.');
      await i.deferReply();
      const photo = await savePhoto(file);
      let c;
      try {
        c = rp.createCharacter(...ids(i), { ...patch, photo, weapon: opt('무기'), location: opt('시작지점') });
      } catch (error) {
        await removePhoto(photo);
        throw error;
      }
      return i.editReply({ content: `**${escapeMd(c.name)}**, ${c.location}에서 눈을 뜹니다.`, files: [await card(c)] });
    }
    const old = rp.character(...ids(i));
    if (!file && !Object.values(patch).some(Boolean)) throw new UserError('바꿀 항목을 하나 이상 입력해 주세요.');
    await i.deferReply();
    const c = rp.editCharacter(...ids(i), { ...patch, photo: await savePhoto(file) });
    if (file) await removePhoto(old.photo);
    return i.editReply({ content: '캐릭터를 수정했습니다.', files: [await card(c)] });
  },
};

const 연기 = {
  rpOnly: true,
  data: new Slash().setName('연기').setDescription('내 캐릭터로 말하거나 행동합니다')
    .addStringOption((o) => o.setName('대사').setDescription('캐릭터가 하는 말').setMaxLength(1500))
    .addStringOption((o) => o.setName('행동').setDescription('캐릭터의 행동 묘사').setMaxLength(1000)),
  async execute(i) {
    const c = rp.character(...ids(i));
    const [line, action] = [i.options.getString('대사'), i.options.getString('행동')];
    if (!line && !action) throw new UserError('대사나 행동 중 하나는 입력해 주세요.');
    const text = [action && `*${escapeMd(action)}*`, line && `“${line}”`].filter(Boolean).join('\n\n');
    const e = embed(c.name, text, COLOR.ink).setFooter({ text: c.location });
    const files = [];
    if (c.photo) {
      files.push(new AttachmentBuilder(photoPath(c.photo), { name: 'face.webp' }));
      e.setThumbnail('attachment://face.webp');
    }
    return i.reply({ embeds: [e], files });
  },
};

const 이동 = {
  rpOnly: true,
  data: new Slash().setName('이동').setDescription('다른 지역으로 이동합니다')
    .addStringOption((o) => o.setName('지역').setDescription('갈 곳').setAutocomplete(true).setRequired(true)),
  autocomplete: (i) => suggest(i, pick(rp.locations(i.guildId), (l) => `위험 ${l.danger}, ${rp.foeOf(l)}`)),
  execute(i) {
    const { character: c, place } = rp.travel(...ids(i), i.options.getString('지역'));
    return i.reply({ embeds: [embed(place.name, `${escapeMd(c.name)}, ${josa(c.location, '을')} 떠나 도착했습니다.\n\n${place.descr}\n\n출현 ${rp.foeOf(place)}\n위험도 ${place.danger} · 기본 보상 ${money(place.reward)}`)] });
  },
};

const 사냥 = {
  rpOnly: true,
  data: new Slash().setName('사냥').setDescription('현재 지역에서 사냥해 LEVC와 경험치를 얻습니다'),
  execute(i) {
    const r = rp.hunt(...ids(i));
    const text = [
      r.win ? `${escapeMd(r.character.name)}, ${josa(r.character.weapon, '으로')} ${r.foe} 처치.` : `${escapeMd(r.character.name)}, ${r.foe} 앞에서 상처를 입고 물러났습니다.`,
      `성공 확률 ${Math.round(r.chance * 100)}%`,
      `${r.win ? `**+${money(r.reward)}** · ` : ''}+${r.xp} XP`,
      r.levelUp && `레벨 ${r.levelUp} 달성. 장 등급 ${rp.rankOf(r.levelUp)}`,
    ].filter(Boolean).join('\n');
    return i.reply({ embeds: [embed(`${r.place.name}: 사냥 ${r.win ? '성공' : '실패'}`, text, r.win ? COLOR.main : COLOR.ink)] });
  },
};

const duels = new Map();
const 결투 = {
  rpOnly: true,
  data: new Slash().setName('결투').setDescription('다른 캐릭터에게 결투를 신청합니다')
    .addUserOption((o) => o.setName('상대').setDescription('결투 상대').setRequired(true))
    .addIntegerOption((o) => o.setName('판돈').setDescription('이긴 쪽이 받는 LEVC').setMinValue(0).setMaxValue(MAX_AMOUNT)),
  async execute(i) {
    const target = i.options.getUser('상대');
    const bet = i.options.getInteger('판돈') ?? 0;
    const { duel, maxBet } = settings(i.guildId);
    if (!duel) throw new UserError('이 서버에서는 결투를 쓸 수 없습니다.');
    if (bet > maxBet) throw new UserError(`판돈은 ${money(maxBet)}까지입니다.`);
    if (target.bot || target.id === i.user.id) throw new UserError('다른 유저를 골라 주세요.');
    const [a, b] = [rp.character(...ids(i)), rp.character(i.guildId, target.id, true)];
    if (rp.wallet(...ids(i)).balance < bet) throw new UserError('잔액이 부족합니다.');
    const id = randomUUID();
    duels.set(id, { a: a.user, b: b.user, bet });
    setTimeout(() => duels.delete(id), 120_000).unref();
    const button = (act, label, style) => new ButtonBuilder().setCustomId(`duel:${act}:${id}`).setLabel(label).setStyle(style);
    return i.reply({
      content: `<@${b.user}>`,
      allowedMentions: { users: [b.user] },
      embeds: [embed(`${a.name} 대 ${b.name}`, `전투력 ${a.power} 대 ${b.power}${bet ? `\n판돈 ${money(bet)}` : ''}\n${stamp(Date.now() + 120_000)} 만료`)],
      components: [new ActionRowBuilder().addComponents(button('yes', '수락', ButtonStyle.Danger), button('no', '거절', ButtonStyle.Secondary))],
    });
  },
};

const 상점 = {
  data: new Slash().setName('상점').setDescription('무기와 도구를 사고팝니다')
    .addSubcommand((s) => s.setName('목록').setDescription('파는 무기와 도구를 봅니다')
      .addStringOption((o) => o.setName('종류').setDescription('비우면 둘 다').addChoices({ name: '무기', value: '무기' }, { name: '도구', value: '도구' })))
    .addSubcommand((s) => s.setName('구매').setDescription('무기나 도구를 삽니다')
      .addStringOption((o) => o.setName('상품').setDescription('살 무기나 도구').setAutocomplete(true).setRequired(true))
      .addIntegerOption((o) => o.setName('개수').setDescription('도구 개수 (비우면 1)').setMinValue(1).setMaxValue(99)))
    .addSubcommand((s) => s.setName('판매').setDescription('가진 무기를 되팝니다')
      .addStringOption((o) => o.setName('무기').setDescription('팔 무기').setAutocomplete(true).setRequired(true))),
  autocomplete(i) {
    if (i.options.getSubcommand() === '판매') return suggest(i, pick(rp.inventory(...ids(i)).filter((w) => rp.resale(i.guildId, w)), (w) => money(rp.resale(i.guildId, w))));
    // 자동 완성은 25개까지라 도구가 밀려나지 않게 앞에 둔다
    return suggest(i, [...pick(list(i.guildId, 'items'), (x) => money(x.price)), ...pick(rp.weapons(i.guildId), (w) => `공격 ${w.atk}, ${money(w.price)}`)]);
  },
  execute(i) {
    const sub = i.options.getSubcommand();
    if (sub === '목록') {
      const rows = rp.weapons(i.guildId).map((w) => `**${w.name}** · 공격 ${w.atk} · ${w.price ? money(w.price) : '무료'}\n${w.descr}`);
      const tools = list(i.guildId, 'items').map((x) => `**${x.name}** · ${money(x.price)}\n${x.descr}`);
      const kind = i.options.getString('종류');
      const limit = kind ? 3800 : 2700; // 한 답장에 들어가는 글자 수는 모두 합쳐 6000자까지다
      return i.reply({ embeds: [
        kind !== '도구' && embed('무기', fitRows(rows, limit)),
        kind !== '무기' && embed('도구', `${fitRows(tools, limit)}\n\n\`/사용\`으로 씁니다. 종류마다 하루 ${settings(i.guildId).itemUses}번까지입니다.`),
      ].filter(Boolean) });
    }
    if (sub === '판매') {
      const { weapon, amount, balance } = rp.sell(...ids(i), i.options.getString('무기'));
      return i.reply({ embeds: [embed(`${weapon.name} 판매`, `**+${money(amount)}**\n잔액 ${money(balance)}`, COLOR.ok)] });
    }
    const name = i.options.getString('상품');
    const count = i.options.getInteger('개수') ?? 1;
    if (find(i.guildId, 'items', name)) {
      const { balance } = buyItem(...ids(i), name, count);
      return i.reply({ embeds: [embed(`${name} ${count}개 구매`, `남은 돈 ${money(balance)}\n\`/사용\`으로 쓸 수 있습니다.`, COLOR.ok)] });
    }
    if (count > 1) throw new UserError('무기는 한 자루씩만 살 수 있습니다.');
    const { weapon, balance } = rp.buy(...ids(i), name);
    return i.reply({ embeds: [embed(`${weapon.name} 구매`, `남은 돈 ${money(balance)}\n\`/장착\`으로 바꿔 들 수 있습니다.`, COLOR.ok)] });
  },
};

const 장착 = {
  data: new Slash().setName('장착').setDescription('가진 무기를 바꿔 듭니다')
    .addStringOption((o) => o.setName('무기').setDescription('들 무기').setAutocomplete(true).setRequired(true)),
  autocomplete: (i) => suggest(i, pick(rp.inventory(...ids(i)), (w) => `공격 ${w.atk}`)),
  execute(i) {
    const c = rp.equip(...ids(i), i.options.getString('무기'));
    return i.reply({ embeds: [embed(`${c.weapon} 장착`, `전투력 ${c.power}`, COLOR.ok)] });
  },
};

const 지갑 = {
  data: new Slash().setName('지갑').setDescription('잔액과 최근 거래를 봅니다')
    .addUserOption((o) => o.setName('유저').setDescription('볼 사람 (비우면 나)')),
  execute(i) {
    const user = i.options.getUser('유저') ?? i.user;
    if (user.bot) throw new UserError('봇에게는 지갑이 없습니다.');
    const e = embed(money(rp.wallet(i.guildId, user.id).balance), `<@${user.id}>`);
    if (user.id !== i.user.id) return i.reply({ embeds: [e] });
    const rows = rp.history(...ids(i)).map((r) => `${r.delta > 0 ? '+' : ''}${r.delta.toLocaleString('ko-KR')} · ${r.reason} · ${stamp(r.at)}`);
    return i.reply({ embeds: [e.addFields({ name: '최근 거래', value: rows.join('\n').slice(0, 1024) })], flags: EPHEMERAL });
  },
};

const 출석 = {
  data: new Slash().setName('출석').setDescription('하루 한 번 LEVC를 받습니다'),
  execute(i) {
    const r = rp.daily(...ids(i));
    return i.reply({ embeds: [embed(`+${money(r.amount)}`, `연속 출석 ${r.streak}일 · 잔액 ${money(r.balance)}`)] });
  },
};

const 송금 = {
  data: new Slash().setName('송금').setDescription('다른 사람에게 LEVC를 보냅니다')
    .addUserOption((o) => o.setName('유저').setDescription('받을 사람').setRequired(true)).addIntegerOption(amountOption),
  execute(i) {
    const user = i.options.getUser('유저');
    if (!settings(i.guildId).transfer) throw new UserError('이 서버에서는 송금을 쓸 수 없습니다.');
    if (user.bot) throw new UserError('봇에게는 보낼 수 없습니다.');
    const amount = i.options.getInteger('금액');
    const left = rp.transfer(...ids(i), user.id, amount);
    return i.reply({ embeds: [embed(`${money(amount)} 송금`, `<@${i.user.id}> → <@${user.id}>\n남은 돈 ${money(left)}`, COLOR.ok)] });
  },
};

const 부자순위 = {
  data: new Slash().setName('부자순위').setDescription('LEVC 보유 순위를 봅니다'),
  execute: (i) => i.reply({
    embeds: [embed('LEVC 보유 순위', rp.richest(i.guildId).map((r, n) => `${n + 1}. <@${r.user}> · ${money(r.balance)}`).join('\n') || '아직 지갑을 연 사람이 없습니다.')],
  }),
};

const 백과 = {
  data: new Slash().setName('백과').setDescription('라시안컷 세계관을 찾아봅니다')
    .addStringOption((o) => o.setName('항목').setDescription('찾을 항목 (비우면 전체 목록)').setAutocomplete(true)),
  autocomplete: (i) => suggest(i, pick(LORE, (x) => x.group)),
  execute(i) {
    const name = i.options.getString('항목')?.trim();
    if (!name) {
      const groups = Object.entries(Object.groupBy(LORE, (x) => x.group));
      return i.reply({ embeds: [embed('라시안컷 백과', '`/백과 항목`에 이름을 넣으면 자세히 볼 수 있습니다.')
        .addFields(groups.map(([group, rows]) => ({ name: group, value: rows.map((x) => x.name).join(', ') })))] });
    }
    const x = LORE.find((e) => e.name.toLowerCase() === name.toLowerCase());
    if (!x) throw new UserError('백과에 없는 항목입니다. 자동 완성 목록에서 골라 주세요.');
    return i.reply({ embeds: [embed(x.name, x.text).setFooter({ text: x.legacy ? `${x.group} (구버전 문서 기준)` : x.group })] });
  },
};

const nameOption = (o) => o.setName('이름').setDescription('이름').setMaxLength(24).setRequired(true);
const descrOption = (o) => o.setName('설명').setDescription('짧은 설명').setMaxLength(150).setRequired(true);
const starterOption = (o) => o.setName('시작용').setDescription('캐릭터 생성 때 고를 수 있게 할까요?').setRequired(true);
const int = (name, desc, min, max) => (o) => o.setName(name).setDescription(desc).setMinValue(min).setMaxValue(max).setRequired(true);
const 세계관 = {
  data: new Slash().setName('세계관').setDescription('이 서버의 무기와 지역을 편집합니다').setDefaultMemberPermissions(PERM.ManageGuild)
    .addSubcommand((s) => s.setName('무기저장').setDescription('무기를 추가하거나 같은 이름을 덮어씁니다')
      .addStringOption(nameOption).addIntegerOption(int('공격력', '공격력', 1, 1000)).addIntegerOption(int('가격', 'LEVC 가격', 0, MAX_AMOUNT))
      .addBooleanOption(starterOption).addStringOption(descrOption))
    .addSubcommand((s) => s.setName('지역저장').setDescription('지역을 추가하거나 같은 이름을 덮어씁니다')
      .addStringOption(nameOption).addIntegerOption(int('위험도', '높을수록 사냥이 어렵습니다', 0, 1000)).addIntegerOption(int('보상', '사냥 기본 보상', 0, 1_000_000))
      .addBooleanOption(starterOption).addStringOption(descrOption))
    .addSubcommand((s) => s.setName('무기삭제').setDescription('무기를 지웁니다').addStringOption((o) => nameOption(o).setAutocomplete(true)))
    .addSubcommand((s) => s.setName('지역삭제').setDescription('지역을 지웁니다').addStringOption((o) => nameOption(o).setAutocomplete(true))),
  permission: [PERM.ManageGuild, '서버 관리하기'],
  autocomplete: (i) => suggest(i, pick(i.options.getSubcommand() === '무기삭제' ? rp.weapons(i.guildId) : rp.locations(i.guildId))),
  execute(i) {
    const sub = i.options.getSubcommand();
    const name = i.options.getString('이름').trim();
    if (!name) throw new UserError('이름을 입력해 주세요.');
    if (sub.endsWith('삭제')) {
      rp.removeWorldItem(i.guildId, sub === '무기삭제' ? 'weapon' : 'location', name);
      return i.reply({ embeds: [embed(`${name} 삭제`, null, COLOR.ok)], flags: EPHEMERAL });
    }
    const weapon = sub === '무기저장';
    const existing = weapon ? rp.weapons(i.guildId) : rp.locations(i.guildId);
    const starter = i.options.getBoolean('시작용');
    if (!starter && !existing.some((r) => r.starter && r.name !== name)) throw new UserError('시작용이 최소 한 개는 있어야 합니다.');
    const base = { name, starter, descr: i.options.getString('설명') };
    if (weapon) rp.saveWeapon(i.guildId, { ...base, atk: i.options.getInteger('공격력'), price: i.options.getInteger('가격') });
    else rp.saveLocation(i.guildId, { ...base, danger: i.options.getInteger('위험도'), reward: i.options.getInteger('보상') });
    return i.reply({ embeds: [embed(`${name} 저장`, base.descr, COLOR.ok)], flags: EPHEMERAL });
  },
};

const 경제관리 = {
  data: new Slash().setName('경제관리').setDescription('LEVC를 지급하거나 회수합니다').setDefaultMemberPermissions(PERM.ManageGuild)
    .addStringOption((o) => o.setName('작업').setDescription('지급 또는 회수').setRequired(true).addChoices({ name: '지급', value: '지급' }, { name: '회수', value: '회수' }))
    .addUserOption((o) => o.setName('유저').setDescription('대상').setRequired(true)).addIntegerOption(amountOption),
  permission: [PERM.ManageGuild, '서버 관리하기'],
  execute(i) {
    const [act, user, amount] = [i.options.getString('작업'), i.options.getUser('유저'), i.options.getInteger('금액')];
    if (user.bot) throw new UserError('봇에게는 지갑이 없습니다.');
    const balance = rp.changeBalance(i.guildId, user.id, act === '지급' ? amount : -amount, `관리자 ${act}`);
    return i.reply({ embeds: [embed(`${money(amount)} ${act}`, `<@${user.id}> · 잔액 ${money(balance)}`, COLOR.ok)] });
  },
};

export const commands = [캐릭터, 연기, 이동, 사냥, 결투, 상점, 장착, 지갑, 출석, 송금, 부자순위, 백과, 세계관, 경제관리];

export const buttons = {
  async chardel(i) {
    const c = rp.deleteCharacter(...ids(i));
    await i.update({ embeds: [embed('삭제했습니다', `**${escapeMd(c.name)}**의 기록이 사라졌습니다.`, COLOR.ink)], components: [] });
    await removePhoto(c.photo);
  },
  async duel(i, act, id) {
    const d = duels.get(id);
    if (!d) return i.update({ content: '', components: [], embeds: [embed('만료된 결투입니다', null, COLOR.ink)] });
    if (i.user.id !== d.b && !(act === 'no' && i.user.id === d.a)) throw new UserError('결투를 신청받은 사람만 답할 수 있습니다.');
    duels.delete(id); // 결과 처리 전에 지워 두 번 눌러도 한 번만 진행된다
    if (act === 'no') return i.update({ content: '', components: [], embeds: [embed('결투가 취소되었습니다', null, COLOR.ink)] });
    const r = rp.duel(i.guildId, d.a, d.b, d.bet);
    return i.update({
      content: '', components: [],
      embeds: [embed(`${r.winner.name} 승리`, `${escapeMd(r.winner.name)}의 ${josa(r.winner.weapon, '이')} ${josa(escapeMd(r.loser.name), '을')} 쓰러뜨렸습니다.\n승률 ${Math.round(r.chance * 100)}%${d.bet ? `\n<@${r.winner.user}> **+${money(d.bet)}**` : ''}`)],
    });
  },
};
