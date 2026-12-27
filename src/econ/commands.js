import {
  ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, SlashCommandBuilder as Slash,
} from 'discord.js';
import { randomUUID } from 'node:crypto';
import { hideoutCard, stockCard } from '../lib/cards.js';
import { COLOR, EPHEMERAL, UserError, embed, escapeMd, fitRows, josa, money, stamp, suggest } from '../lib/util.js';
import { settings } from '../settings.js';
import { photoPath, removePhoto, savePhoto } from '../rp/photos.js';
import { list } from './catalog.js';
import * as hide from './hideout.js';
import * as eco from './service.js';

const ids = (i) => [i.guildId, i.user.id];
const num = (n) => n.toLocaleString('ko-KR');
const signed = (n) => `${n > 0 ? '+' : ''}${money(n)}`;
const percent = (x) => `${x > 0 ? '+' : ''}${(x * 100).toFixed(1)}%`;
// 목록이 서버마다 달라 고정 선택지 대신 자동 완성을 쓴다
const complete = (i, rows, note) => suggest(i, rows.map((x) => ({ name: `${x.name} (${note(x)})`, value: x.name })));
const row = (...c) => new ActionRowBuilder().addComponents(c);
const pay = ([low, high]) => (low === high ? `보수 ${low}%` : `보수 ${low}~${high}%`);

const 직업 = {
  data: new Slash().setName('직업').setDescription('직업을 고르고 경력을 쌓습니다')
    .addSubcommand((s) => s.setName('목록').setDescription('고를 수 있는 직업을 봅니다'))
    .addSubcommand((s) => s.setName('선택').setDescription('직업을 정합니다. 바꾸면 직급은 처음부터입니다')
      .addStringOption((o) => o.setName('직업').setDescription('직업').setAutocomplete(true).setRequired(true)))
    .addSubcommand((s) => s.setName('정보').setDescription('직업, 직급, 경력을 봅니다')
      .addUserOption((o) => o.setName('유저').setDescription('볼 사람 (비우면 나)')))
    .addSubcommand((s) => s.setName('그만두기').setDescription('직업을 그만둡니다. 경력은 남습니다')),
  autocomplete: (i) => complete(i, list(i.guildId, 'jobs'), (j) => `경력 ${j.career}회부터`),
  execute(i) {
    const sub = i.options.getSubcommand();
    if (sub === '목록') {
      const { career, job } = eco.employment(...ids(i));
      const rows = list(i.guildId, 'jobs').map((j) => `**${j.name}**${j.name === job?.name ? ' (지금 직업)' : ''} · ${pay(j.pay)} · ${j.career ? `경력 ${j.career}회부터` : '누구나'}\n${j.descr}`);
      return i.reply({ embeds: [embed('직업', `내 경력 ${career}회. 일하거나 의뢰에 성공할 때마다 1회씩 쌓입니다.\n\n${fitRows(rows)}`)] });
    }
    if (sub === '선택') {
      const j = eco.chooseJob(...ids(i), i.options.getString('직업'));
      return i.reply({ embeds: [embed(`${j.name}`, `${j.descr}\n${pay(j.pay)} · 직급 ${settings(i.guildId).jobRanks[0]}\n\`/일하기\`로 시작하세요.`, COLOR.ok)] });
    }
    if (sub === '그만두기') {
      const j = eco.quitJob(...ids(i));
      return i.reply({ embeds: [embed('직업을 그만뒀습니다', `${j.name} 직급은 사라졌고 경력은 남아 있습니다.`, COLOR.ink)] });
    }
    const user = i.options.getUser('유저') ?? i.user;
    const e = eco.employment(i.guildId, user.id);
    const lines = [`<@${user.id}>`, `경력 ${e.career}회`];
    if (e.job) lines.push(`직급 ${e.title} (보수 +${e.rank * settings(i.guildId).jobBonus}%)`, e.next ? `다음 직급까지 ${e.next}회` : '가장 높은 직급입니다.');
    return i.reply({ embeds: [embed(e.job?.name ?? '직업 없음', lines.join('\n'))] });
  },
};

const 일하기 = {
  data: new Slash().setName('일하기').setDescription('일해서 LEVC를 법니다. 직업이 있으면 보수가 달라집니다'),
  execute(i) {
    const r = eco.work(...ids(i));
    const text = [r.job?.line ?? '잡일을 마쳤습니다. `/직업 선택`으로 직업을 가질 수 있습니다.', r.promoted && `**${josa(r.promoted, '으로')} 승진했습니다.**`, `잔액 ${money(r.balance)}`];
    return i.reply({ embeds: [embed(`+${money(r.amount)}`, text.filter(Boolean).join('\n'))] });
  },
};

const offers = new Map();
const 의뢰 = {
  data: new Slash().setName('의뢰').setDescription('사무소에 들어온 의뢰 중 하나를 고릅니다'),
  execute(i) {
    const list = eco.errands(...ids(i));
    const id = randomUUID();
    offers.set(id, { user: i.user.id, list });
    setTimeout(() => offers.delete(id), 120_000).unref();
    return i.reply({
      embeds: [embed('들어온 의뢰', `${list.map((e) => `**${e.title}**\n${e.label} · 성공 ${e.chance}% · ${money(e.pay)}`).join('\n\n')}\n\n실패하면 보수가 없습니다. ${stamp(Date.now() + 120_000)} 만료`)],
      components: [row(...list.map((e, n) => new ButtonBuilder().setCustomId(`errand:${id}:${n}`).setLabel(`${e.label}: ${e.title}`).setStyle(e.chance < 50 ? ButtonStyle.Danger : e.chance < 80 ? ButtonStyle.Primary : ButtonStyle.Secondary)))],
    });
  },
};

const 가방 = {
  data: new Slash().setName('가방').setDescription('가진 도구를 봅니다'),
  execute(i) {
    const rows = eco.bag(...ids(i)).map((x) => `**${x.name}** ${x.n}개\n${x.descr}`);
    return i.reply({ embeds: [embed('가방', fitRows(rows) || '비어 있습니다. `/상점 목록`에서 도구를 살 수 있습니다.')], flags: EPHEMERAL });
  },
};

const 사용 = {
  data: new Slash().setName('사용').setDescription('가방의 도구를 씁니다')
    .addStringOption((o) => o.setName('도구').setDescription('쓸 도구').setAutocomplete(true).setRequired(true)),
  autocomplete: (i) => suggest(i, eco.bag(...ids(i)).map((x) => ({ name: `${x.name} (${x.n}개)`, value: x.name }))),
  execute(i) {
    const { item, left } = eco.useItem(...ids(i), i.options.getString('도구'));
    return i.reply({ embeds: [embed(`${item.name} 사용`, `${item.descr}.\n오늘 ${left}번 더 쓸 수 있습니다.`, COLOR.ok)] });
  },
};

const stockOption = (o) => o.setName('종목').setDescription('종목').setAutocomplete(true).setRequired(true);
const qtyOption = (o) => o.setName('수량').setDescription('몇 주').setMinValue(1).setMaxValue(1_000_000).setRequired(true);
const 주식 = {
  data: new Slash().setName('주식').setDescription('기업의 주식을 사고팝니다')
    .addSubcommand((s) => s.setName('시세').setDescription('모든 종목의 가격과 소식을 봅니다'))
    .addSubcommand((s) => s.setName('차트').setDescription('가격 흐름을 그림으로 봅니다').addStringOption(stockOption))
    .addSubcommand((s) => s.setName('구매').setDescription('지금 가격에 삽니다').addStringOption(stockOption).addIntegerOption(qtyOption))
    .addSubcommand((s) => s.setName('판매').setDescription('지금 가격에 팝니다').addStringOption(stockOption).addIntegerOption(qtyOption))
    .addSubcommand((s) => s.setName('보유').setDescription('내 주식과 손익을 봅니다')),
  autocomplete: (i) => complete(i, eco.market(i.guildId), (x) => money(x.price)),
  async execute(i) {
    const sub = i.options.getSubcommand();
    const name = i.options.getString('종목');
    const qty = i.options.getInteger('수량');
    if (sub === '시세') {
      const list = eco.market(i.guildId);
      const rows = list.map((x) => `**${x.name}** ${money(x.price)} (${percent(x.change)})\n${x.descr}`);
      const news = list.filter((x) => x.news).sort((a, b) => b.newsAt - a.newsAt).slice(0, 3).map((x) => `${x.name}, ${x.news} · ${stamp(x.newsAt)}`);
      const e = embed('주식 시세', `${fitRows(rows)}\n\n다음 변동 ${stamp(list[0].nextAt)}`);
      if (news.length) e.addFields({ name: '최근 소식', value: news.join('\n') });
      return i.reply({ embeds: [e] });
    }
    if (sub === '차트') {
      const stock = eco.market(i.guildId).find((x) => x.name === name);
      if (!stock) throw new UserError('그런 종목이 없습니다.');
      await i.deferReply();
      const png = await stockCard(stock, eco.priceHistory(i.guildId, name));
      return i.editReply({ files: [new AttachmentBuilder(png, { name: 'stock.png', description: `${name}, 현재 ${money(stock.price)}, 직전 대비 ${percent(stock.change)}` })] });
    }
    if (sub === '보유') {
      const list = eco.portfolio(...ids(i));
      if (!list.length) return i.reply({ embeds: [embed('보유 주식', '가진 주식이 없습니다.')], flags: EPHEMERAL });
      const [value, cost] = [list.reduce((n, x) => n + x.value, 0), list.reduce((n, x) => n + x.cost, 0)];
      const rows = list.map((x) => `**${x.name}** ${num(x.qty)}주 · ${money(x.value)}\n한 주 평균 ${money(Math.round(x.cost / x.qty))} · ${signed(x.value - x.cost)} (${percent(x.value / x.cost - 1)})`);
      return i.reply({ embeds: [embed(`보유 주식 ${money(value)}`, `손익 **${signed(value - cost)}**\n\n${fitRows(rows)}`)], flags: EPHEMERAL });
    }
    if (sub === '구매') {
      const r = eco.buyStock(...ids(i), name, qty);
      return i.reply({ embeds: [embed(`${name} ${num(qty)}주 구매`, `한 주 ${money(r.stock.price)} · 수수료 ${money(r.fee)}\n낸 돈 **${money(r.total)}** · 보유 ${num(r.qty)}주\n잔액 ${money(r.balance)}`, COLOR.ok)] });
    }
    const r = eco.sellStock(...ids(i), name, qty);
    return i.reply({ embeds: [embed(`${name} ${num(qty)}주 판매`, `한 주 ${money(r.stock.price)} · 수수료 ${money(r.fee)}\n받은 돈 **${money(r.total)}** · 손익 ${signed(r.profit)}\n남은 주식 ${num(r.qty)}주 · 잔액 ${money(r.balance)}`, r.profit < 0 ? COLOR.danger : COLOR.ok)] });
  },
};

const shopLines = (s) => [
  `주인 <@${s.user}> · ${s.info.name} · 규모 ${s.level}단계`,
  `별점 **${s.stars.toFixed(1)}** (평가 ${s.reviews}개)`,
  `시간당 매출 ${money(s.rate)}`,
].join('\n');
const 가게 = {
  data: new Slash().setName('가게').setDescription('내 가게를 열고 운영합니다')
    .addSubcommand((s) => s.setName('업종').setDescription('차릴 수 있는 가게와 비용을 봅니다'))
    .addSubcommand((s) => s.setName('열기').setDescription('가게를 엽니다 (한 사람당 하나)')
      .addStringOption((o) => o.setName('업종').setDescription('업종').setAutocomplete(true).setRequired(true))
      .addStringOption((o) => o.setName('이름').setDescription('가게 이름').setMaxLength(30).setRequired(true)))
    .addSubcommand((s) => s.setName('현황').setDescription('별점과 쌓인 매출을 봅니다')
      .addUserOption((o) => o.setName('유저').setDescription('볼 사람 (비우면 나)')))
    .addSubcommand((s) => s.setName('정산').setDescription('쌓인 매출을 받습니다'))
    .addSubcommand((s) => s.setName('확장').setDescription('가게 규모를 한 단계 키웁니다'))
    .addSubcommand((s) => s.setName('평가').setDescription('다른 사람의 가게에 별점을 줍니다. 다시 주면 바뀝니다')
      .addUserOption((o) => o.setName('유저').setDescription('가게 주인').setRequired(true))
      .addNumberOption((o) => o.setName('별점').setDescription('0.5에서 5').setRequired(true)
        .addChoices(Array.from({ length: 10 }, (_, n) => ({ name: `${(n + 1) / 2}점`, value: (n + 1) / 2 })))))
    .addSubcommand((s) => s.setName('순위').setDescription('시간당 매출이 높은 가게를 봅니다'))
    .addSubcommand((s) => s.setName('폐업').setDescription('가게를 닫고 투자금 일부를 돌려받습니다')),
  autocomplete: (i) => complete(i, list(i.guildId, 'shops'), (x) => `개업 ${money(x.price)}`),
  execute(i) {
    const { bizHours, bizRefund } = settings(i.guildId);
    const sub = i.options.getSubcommand();
    const reply = (title, text, color) => i.reply({ embeds: [embed(title, text, color)] });
    switch (sub) {
      case '업종': return reply('가게 업종', `${fitRows(list(i.guildId, 'shops').map((s) => `**${s.name}** · 개업 ${money(s.price)} · 시간당 약 ${money(eco.baseRate(i.guildId, s))}\n${s.descr}`))}\n\n매출은 규모와 별점에 따라 달라지고 ${bizHours}시간치까지 쌓입니다.`);
      case '열기': {
        const name = i.options.getString('이름').trim();
        if (!name) throw new UserError('가게 이름을 입력해 주세요.');
        const s = eco.openShop(...ids(i), i.options.getString('업종'), name);
        return reply(`${s.name} 개업`, `${shopLines(s)}\n\n한 시간 뒤부터 \`/가게 정산\`으로 매출을 받을 수 있습니다.`, COLOR.ok);
      }
      case '현황': {
        const user = i.options.getUser('유저') ?? i.user;
        const mine = user.id === i.user.id;
        const s = eco.shop(i.guildId, user.id, Date.now(), !mine);
        return reply(s.name, `${shopLines(s)}${mine ? `\n\n쌓인 매출 **${money(s.pending)}** (${Math.floor(s.hours)} / ${bizHours}시간)\n${s.canUpgrade ? `다음 확장 ${money(s.upgrade)}` : '가장 큰 규모입니다.'}` : ''}`);
      }
      case '정산': {
        const r = eco.settleShop(...ids(i));
        return reply(`+${money(r.amount)}`, `${escapeMd(r.shop.name)} · ${Math.floor(r.shop.hours)}시간 영업\n${r.event ? `${r.event}\n` : ''}잔액 ${money(r.balance)}`);
      }
      case '확장': {
        const r = eco.upgradeShop(...ids(i));
        return reply(`${r.shop.name} 규모 ${r.shop.level}단계`, `비용 ${money(r.cost)} · 시간당 매출 ${money(r.shop.rate)}${r.settled ? `\n쌓여 있던 매출 ${money(r.settled)}도 받았습니다.` : ''}\n잔액 ${money(r.balance)}`, COLOR.ok);
      }
      case '평가': {
        const user = i.options.getUser('유저');
        const stars = i.options.getNumber('별점');
        const s = eco.reviewShop(i.guildId, i.user.id, user.id, stars);
        return reply(`${s.name}에 ${stars}점`, `지금 별점 **${s.stars.toFixed(1)}** (평가 ${s.reviews}개)`);
      }
      case '순위': return reply('가게 순위', eco.shopRanking(i.guildId).map((s, n) => `${n + 1}. **${escapeMd(s.name)}** <@${s.user}>\n${s.info.name} ${s.level}단계 · 별점 ${s.stars.toFixed(1)} · 시간당 ${money(s.rate)}`).join('\n\n') || '아직 문을 연 가게가 없습니다.');
      default: {
        const s = eco.shop(...ids(i));
        return i.reply({
          embeds: [embed('가게를 닫을까요?', `**${escapeMd(s.name)}**의 규모와 별점이 사라집니다.\n돌려받는 돈 ${money(s.refund + s.pending)} (투자금의 ${bizRefund}%와 쌓인 매출)`, COLOR.danger)],
          components: [row(new ButtonBuilder().setCustomId('bizclose').setLabel('폐업').setStyle(ButtonStyle.Danger))],
          flags: EPHEMERAL,
        });
      }
    }
  },
};

const roomOption = (o) => o.setName('시설').setDescription('시설').setAutocomplete(true).setRequired(true);
async function hideoutFiles(h) {
  const png = await hideoutCard({ ...h, photo: photoPath(h.photo) });
  const built = h.rooms.map((r) => `${r.name} ${r.level}단계`).join(', ') || '시설 없음';
  return [new AttachmentBuilder(png, { name: 'hideout.png', description: `${h.name}, ${h.kind}, ${built}`.slice(0, 1000) })];
}
const 은신처 = {
  data: new Slash().setName('은신처').setDescription('나만의 은신처를 마련하고 꾸밉니다')
    .addSubcommand((s) => s.setName('목록').setDescription('구할 수 있는 은신처를 봅니다'))
    .addSubcommand((s) => s.setName('마련').setDescription('은신처를 구합니다. 이미 있으면 시설을 가지고 이사합니다')
      .addStringOption((o) => o.setName('장소').setDescription('은신처').setAutocomplete(true).setRequired(true)))
    .addSubcommand((s) => s.setName('보기').setDescription('내 은신처나 다른 사람이 공개한 은신처를 봅니다')
      .addUserOption((o) => o.setName('유저').setDescription('찾아갈 사람 (비우면 나)')))
    .addSubcommand((s) => s.setName('꾸미기').setDescription('입력한 항목만 바꿉니다')
      .addStringOption((o) => o.setName('이름').setDescription('은신처 이름').setMaxLength(24))
      .addStringOption((o) => o.setName('소개').setDescription('어떤 곳인지').setMaxLength(200))
      .addAttachmentOption((o) => o.setName('사진').setDescription('은신처 사진 (8MB 이하)'))
      .addBooleanOption((o) => o.setName('공개').setDescription('다른 사람이 볼 수 있게 할까요? (처음에는 숨김)')))
    .addSubcommand((s) => s.setName('시설').setDescription('지을 수 있는 시설과 효과를 봅니다'))
    .addSubcommand((s) => s.setName('건설').setDescription('시설을 짓거나 한 단계 올립니다').addStringOption(roomOption))
    .addSubcommand((s) => s.setName('철거').setDescription('시설을 허물고 비용 일부를 돌려받습니다').addStringOption(roomOption))
    .addSubcommand((s) => s.setName('휴식').setDescription('쉬고 나면 일하기, 의뢰, 사냥을 바로 다시 할 수 있습니다'))
    .addSubcommand((s) => s.setName('수입').setDescription('시설에서 쌓인 돈을 받습니다'))
    .addSubcommand((s) => s.setName('처분').setDescription('은신처를 정리하고 들인 돈 일부를 돌려받습니다')),
  autocomplete(i) {
    const sub = i.options.getSubcommand();
    if (sub === '마련') return complete(i, list(i.guildId, 'hideouts'), (h) => `${money(h.price)}, 시설 ${h.slots}칸`);
    const built = hide.hideout(...ids(i)).rooms;
    if (sub === '철거') return complete(i, built, (r) => `${r.level}단계`);
    const max = settings(i.guildId).hideoutLevels;
    return complete(i, list(i.guildId, 'rooms'), (r) => {
      const level = (built.find((x) => x.name === r.name)?.level ?? 0) + 1;
      return level > max ? '최고 단계' : `${level}단계, ${money(hide.roomCost(r, level))}`;
    });
  },
  async execute(i) {
    const sub = i.options.getSubcommand();
    const s = settings(i.guildId);
    if (!s.hideout) throw new UserError('이 서버에서는 은신처를 쓸 수 없습니다.');
    const reply = (title, text, color) => i.reply({ embeds: [embed(title, text, color)] });
    // 숨긴 은신처의 이름과 모습은 주인에게만 보인다
    const flags = (h) => (h.open ? {} : { flags: EPHEMERAL });
    switch (sub) {
      case '목록': return reply('은신처', `${fitRows(list(i.guildId, 'hideouts').map((h) => `**${h.name}** ${money(h.price)} · 시설 ${h.slots}칸\n${h.descr}`), 3600)}\n\n한 사람이 하나씩 가집니다. 이사하면 옛집 값의 ${s.hideoutRefund}%를 돌려받습니다.`);
      case '시설': return reply('은신처 시설', `${fitRows(list(i.guildId, 'rooms').map((r) => `**${r.name}** ${money(r.price)}부터\n단계마다 ${hide.effectText(r)} · ${r.descr}`), 3600)}\n\n${s.hideoutLevels}단계까지 올릴 수 있습니다. 비용은 1단계 값에 단계 수를 곱합니다.`);
      case '마련': {
        const r = hide.moveIn(...ids(i), i.options.getString('장소'));
        const text = r.from ? `${escapeMd(r.from)}에서 옮겼습니다. 옛집 값 ${money(r.back)}를 돌려받았습니다.` : '`/은신처 꾸미기`로 이름과 사진을 바꾸고 `/은신처 건설`로 시설을 지어 보세요.';
        await i.deferReply({ flags: EPHEMERAL });
        return i.editReply({ embeds: [embed(`${r.hideout.kind}에 자리를 잡았습니다`, `${text}\n잔액 ${money(r.balance)}`, COLOR.ok)], files: await hideoutFiles(r.hideout) });
      }
      case '보기': {
        const user = i.options.getUser('유저') ?? i.user;
        const mine = user.id === i.user.id;
        const h = mine ? hide.hideout(...ids(i)) : hide.visit(i.guildId, user.id);
        await i.deferReply(flags(h));
        const lines = [`<@${user.id}>의 은신처${mine && !h.open ? ' (숨김)' : ''}`];
        if (mine) lines.push(`오늘 남은 휴식 ${h.rests}회${h.hourly ? ` · 쌓인 수입 ${money(h.pending)}` : ''}`);
        return i.editReply({ content: lines.join('\n'), allowedMentions: { parse: [] }, files: await hideoutFiles(h) });
      }
      case '꾸미기': {
        const old = hide.hideout(...ids(i));
        const opt = (n) => i.options.getString(n)?.trim() || null;
        const [file, open] = [i.options.getAttachment('사진'), i.options.getBoolean('공개')];
        const patch = { name: opt('이름'), bio: opt('소개'), open: open === null ? null : Number(open) };
        if (!file && Object.values(patch).every((x) => x === null)) throw new UserError('바꿀 항목을 하나 이상 입력해 주세요.');
        await i.deferReply(flags(patch.open === null ? old : patch));
        const h = hide.decorate(...ids(i), { ...patch, photo: await savePhoto(file) });
        if (file) await removePhoto(old.photo);
        return i.editReply({ content: `은신처를 꾸몄습니다.${h.open ? '' : ' 지금은 숨겨져 있습니다.'}`, files: await hideoutFiles(h) });
      }
      case '건설': {
        const r = hide.build(...ids(i), i.options.getString('시설'));
        return reply(`${r.room.name} ${r.level}단계`, `${hide.effectText(r.room, r.level)}\n비용 ${money(r.cost)} · 잔액 ${money(r.balance)}`, COLOR.ok);
      }
      case '철거': {
        const name = i.options.getString('시설');
        const r = hide.demolish(...ids(i), name);
        return reply(`${name} 철거`, `돌려받은 돈 ${money(r.back)} · 잔액 ${money(r.balance)}`, COLOR.ink);
      }
      case '휴식': {
        const r = hide.rest(...ids(i));
        return reply('푹 쉬었습니다', `일하기, 의뢰, 사냥을 바로 다시 할 수 있습니다.\n오늘 남은 휴식 ${r.left}회`);
      }
      case '수입': {
        const r = hide.collect(...ids(i));
        return reply(`+${money(r.amount)}`, `은신처 수입 · 잔액 ${money(r.balance)}`);
      }
      default: {
        const h = hide.hideout(...ids(i));
        return i.reply({
          embeds: [embed('은신처를 처분할까요?', `**${escapeMd(h.name)}**의 시설과 사진이 모두 사라집니다.\n돌려받는 돈 ${money(h.refund + h.pending)} (들인 돈의 ${s.hideoutRefund}%와 쌓인 수입)`, COLOR.danger)],
          components: [row(new ButtonBuilder().setCustomId('hideclose').setLabel('처분').setStyle(ButtonStyle.Danger))],
          flags: EPHEMERAL,
        });
      }
    }
  },
};

export const commands = [직업, 일하기, 의뢰, 가방, 사용, 주식, 가게, 은신처];

export const buttons = {
  errand(i, id, n) {
    const offer = offers.get(id);
    if (!offer) return i.update({ components: [], embeds: [embed('만료된 의뢰입니다', null, COLOR.ink)] });
    if (i.user.id !== offer.user) throw new UserError('의뢰를 받은 사람만 고를 수 있습니다. `/의뢰`로 직접 받아 보세요.');
    const errand = offer.list[Number(n)];
    if (!errand) throw new UserError('없는 의뢰입니다.');
    offers.delete(id);
    const r = eco.runErrand(...ids(i), errand);
    return i.update({ components: [], embeds: [embed(`${errand.title}: ${r.win ? '성공' : '실패'}`, `${r.win ? `**+${money(errand.pay)}**` : '보수를 받지 못했습니다.'}${r.promoted ? `\n**${josa(r.promoted, '으로')} 승진했습니다.**` : ''}\n잔액 ${money(r.balance)}`, r.win ? COLOR.ok : COLOR.ink)] });
  },
  async hideclose(i) {
    const { hideout, amount } = hide.leave(...ids(i));
    await i.update({ components: [], embeds: [embed('은신처를 떠났습니다', `돌려받은 돈 ${money(amount)}`, COLOR.ink)] });
    await removePhoto(hideout.photo);
  },
  bizclose(i) {
    const { shop, amount } = eco.closeShop(...ids(i));
    return i.update({ components: [], embeds: [embed(`${shop.name} 폐업`, `돌려받은 돈 ${money(amount)}`, COLOR.ink)] });
  },
};
