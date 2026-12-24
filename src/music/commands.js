import { SlashCommandBuilder as Slash } from 'discord.js';
import { COLOR, EPHEMERAL, PERM, UserError, duration, embed, escapeMd } from '../lib/util.js';
import { settings } from '../settings.js';
import { Player, panel, players } from './player.js';
import { fromAttachment, lookup } from './source.js';

/** 조작하려면 봇과 같은 음성 채널에 있어야 한다. */
function control(i) {
  const player = players.get(i.guildId);
  if (!player) throw new UserError('재생 중인 노래가 없습니다.');
  if (i.member.voice.channelId !== player.channelId) throw new UserError(`<#${player.channelId}>에 들어와야 조작할 수 있습니다.`);
  const { djRole } = settings(i.guildId);
  if (djRole && !i.member.roles.cache.has(djRole) && !i.memberPermissions.has(PERM.ManageGuild)) throw new UserError(`<@&${djRole}> 역할이 있어야 조작할 수 있습니다.`);
  return player;
}

function voiceChannel(i) {
  const channel = i.member.voice.channel;
  if (!channel) throw new UserError('먼저 음성 채널에 들어가 주세요.');
  const player = players.get(i.guildId);
  if (player && player.channelId !== channel.id) throw new UserError(`봇이 이미 <#${player.channelId}>에서 재생 중입니다.`);
  if (!channel.permissionsFor(i.guild.members.me).has([PERM.ViewChannel, PERM.Connect, PERM.Speak])) throw new UserError('봇에게 그 음성 채널의 연결하기, 말하기 권한이 없습니다.');
  return channel;
}

function queueEmbed(player) {
  const rows = player.queue.items.slice(0, 15).map((t, n) => `${n + 1}. ${escapeMd(t.title).slice(0, 120)} · ${duration(t.seconds)}`);
  const more = player.queue.items.length - rows.length;
  return player.nowPlaying().addFields({ name: '대기열', value: (rows.join('\n').slice(0, 1000) || '비어 있습니다.') + (more > 0 ? `\n외 ${more}곡` : '') });
}

const 노래 = {
  data: new Slash().setName('노래').setDescription('음성 채널에서 노래를 틉니다')
    .addSubcommand((s) => s.setName('재생').setDescription('제목이나 주소로 노래를 추가합니다')
      .addStringOption((o) => o.setName('검색').setDescription('노래 제목, 유튜브 또는 사운드클라우드 주소').setMaxLength(300).setRequired(true)))
    .addSubcommand((s) => s.setName('파일').setDescription('음원 파일을 올려 재생합니다')
      .addAttachmentOption((o) => o.setName('음원').setDescription('오디오 파일').setRequired(true)))
    .addSubcommand((s) => s.setName('지금').setDescription('재생 중인 노래와 조작 버튼을 봅니다'))
    .addSubcommand((s) => s.setName('일시정지').setDescription('멈추거나 다시 재생합니다'))
    .addSubcommand((s) => s.setName('건너뛰기').setDescription('다음 노래로 넘어갑니다'))
    .addSubcommand((s) => s.setName('대기열').setDescription('대기 중인 노래를 봅니다'))
    .addSubcommand((s) => s.setName('섞기').setDescription('대기열을 섞습니다'))
    .addSubcommand((s) => s.setName('반복').setDescription('반복 방식을 바꿉니다')
      .addStringOption((o) => o.setName('방식').setDescription('반복 방식').setRequired(true)
        .addChoices({ name: '끄기', value: 'off' }, { name: '한 곡', value: 'one' }, { name: '전체', value: 'all' })))
    .addSubcommand((s) => s.setName('음량').setDescription('음량을 바꿉니다')
      .addIntegerOption((o) => o.setName('값').setDescription('0에서 100').setMinValue(0).setMaxValue(100).setRequired(true)))
    .addSubcommand((s) => s.setName('정지').setDescription('대기열을 비우고 나갑니다')),
  async execute(i) {
    const sub = i.options.getSubcommand();
    if (sub === '재생' || sub === '파일') {
      if (sub === '재생' && !settings(i.guildId).musicWeb) throw new UserError('이 서버에서는 `/노래 파일`만 쓸 수 있습니다.');
      voiceChannel(i);
      await i.deferReply();
      const track = sub === '재생' ? await lookup(i.options.getString('검색')) : fromAttachment(i.options.getAttachment('음원'));
      const channel = voiceChannel(i); // 검색하는 동안 자리를 옮겼을 수 있다
      const player = players.get(i.guildId) ?? new Player(channel, i.channel);
      await player.ready();
      const position = player.enqueue({ ...track, by: i.user.id });
      return i.editReply({ embeds: [embed(position ? `대기열 ${position}번째` : '재생을 시작합니다', `${escapeMd(track.title)} · ${duration(track.seconds)}`)] });
    }
    if (sub === '지금' || sub === '대기열') {
      const player = players.get(i.guildId);
      if (!player) throw new UserError('재생 중인 노래가 없습니다.');
      return i.reply(sub === '지금' ? { embeds: [player.nowPlaying()], components: [panel()] } : { embeds: [queueEmbed(player)] });
    }
    const player = control(i);
    const reply = (title, text) => i.reply({ embeds: [embed(title, text)] });
    switch (sub) {
      case '일시정지': return reply(player.togglePause() ? '일시정지' : '다시 재생합니다');
      case '건너뛰기': return reply('건너뛰었습니다', escapeMd(player.skip()));
      case '섞기': player.queue.shuffle(); return reply('대기열을 섞었습니다');
      case '반복': player.queue.loop = i.options.getString('방식'); return reply(`반복: ${{ off: '끄기', one: '한 곡', all: '전체' }[player.queue.loop]}`);
      case '음량': player.setVolume(i.options.getInteger('값')); return reply(`음량 ${player.volume}%`);
      default: player.destroy(); return reply('재생을 끝냈습니다');
    }
  },
};

export const commands = [노래];
export const buttons = {
  music(i, act) {
    if (act === 'queue') {
      const player = players.get(i.guildId);
      if (!player) throw new UserError('재생 중인 노래가 없습니다.');
      return i.reply({ embeds: [queueEmbed(player)], flags: EPHEMERAL });
    }
    const player = control(i);
    if (act === 'pause') return i.update({ components: [panel(player.togglePause())] });
    if (act === 'skip') player.skip();
    if (act === 'stop') player.destroy();
    return i.update({ components: [], embeds: [embed(act === 'skip' ? '건너뛰었습니다' : '재생을 끝냈습니다', `<@${i.user.id}>`, COLOR.ink)] });
  },
};
