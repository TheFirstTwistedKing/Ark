import {
  AudioPlayerStatus, NoSubscriberBehavior, StreamType, VoiceConnectionStatus as V,
  createAudioPlayer, createAudioResource, entersState, joinVoiceChannel,
} from '@discordjs/voice';
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, Events } from 'discord.js';
import { COLOR, UserError, duration, embed, escapeMd } from '../lib/util.js';
import { settings } from '../settings.js';
import { Queue } from './queue.js';
import { openStream } from './source.js';

export const players = new Map();

export const panel = (paused = false) => {
  const b = (act, label, style = ButtonStyle.Secondary) => new ButtonBuilder().setCustomId(`music:${act}`).setLabel(label).setStyle(style);
  return new ActionRowBuilder().addComponents(b('pause', paused ? '다시 재생' : '일시정지', ButtonStyle.Primary), b('skip', '건너뛰기'), b('queue', '대기열'), b('stop', '정지', ButtonStyle.Danger));
};

export class Player {
  constructor(channel, textChannel) {
    this.guild = channel.guild;
    this.channelId = channel.id;
    this.text = textChannel;
    this.queue = new Queue();
    this.volume = settings(this.guild.id).volume;
    this.source = null;
    this.resource = null;
    this.forced = false;
    this.closed = false;
    this.audio = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Pause } });
    this.connection = joinVoiceChannel({ channelId: channel.id, guildId: this.guild.id, adapterCreator: this.guild.voiceAdapterCreator, selfDeaf: true });
    this.connection.subscribe(this.audio);
    this.connection.on('error', (e) => console.error('[음악] 연결', e.message));
    this.connection.on(V.Disconnected, () => this.recover());
    this.audio.on('error', (e) => console.error('[음악] 재생', e.message));
    this.audio.on(AudioPlayerStatus.Idle, (old) => this.finished(old));
    players.set(this.guild.id, this);
  }

  async ready() {
    try {
      await entersState(this.connection, V.Ready, 20_000);
    } catch {
      this.destroy();
      throw new UserError('음성 채널에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.');
    }
  }

  async recover() {
    try {
      // 채널 이동은 곧바로 다시 연결되고, 강제 퇴장은 그렇지 않다
      await Promise.race([entersState(this.connection, V.Signalling, 5000), entersState(this.connection, V.Connecting, 5000)]);
    } catch { this.destroy(); }
  }

  enqueue(track) {
    const { maxQueue } = settings(this.guild.id);
    if (!this.queue.add(track, maxQueue)) throw new UserError(`대기열이 가득 찼습니다. 최대 ${maxQueue}곡입니다.`);
    if (this.queue.current) return this.queue.items.length;
    this.advance();
    return 0;
  }

  advance(options) {
    if (this.closed) return;
    this.source?.stop();
    this.source = null;
    clearTimeout(this.idleTimer);
    const track = this.queue.next(options);
    if (!track) {
      this.idleTimer = setTimeout(() => this.destroy(), settings(this.guild.id).idleMinutes * 60_000);
      return;
    }
    this.source = openStream(track);
    this.resource = createAudioResource(this.source.stream, { inputType: StreamType.Raw, inlineVolume: true });
    this.resource.volume.setVolumeLogarithmic(this.volume / 100);
    this.audio.play(this.resource);
    this.say({ embeds: [this.nowPlaying()], components: [panel()] });
  }

  finished(old) {
    if (this.closed) return;
    const failed = !this.forced && (old.resource?.playbackDuration ?? 0) < 500;
    const { forced } = this;
    this.forced = false;
    if (failed) {
      const title = this.queue.current?.title;
      console.error('[음악] 재생 실패:', title, this.source?.errors.join('\n').slice(-800));
      this.say({ embeds: [embed('재생하지 못했습니다', escapeMd(title ?? ''), COLOR.danger)] });
    }
    this.advance({ forced: forced || failed, failed });
  }

  skip() {
    if (!this.queue.current) throw new UserError('재생 중인 노래가 없습니다.');
    const { title } = this.queue.current;
    if (this.audio.state.status === AudioPlayerStatus.Idle) this.advance({ forced: true });
    else {
      this.forced = true;
      this.audio.stop(true);
    }
    return title;
  }

  togglePause() {
    if (!this.queue.current) throw new UserError('재생 중인 노래가 없습니다.');
    if (this.audio.state.status === AudioPlayerStatus.Paused) {
      this.audio.unpause();
      return false;
    }
    if (!this.audio.pause()) throw new UserError('아직 노래를 불러오는 중입니다.');
    return true;
  }

  setVolume(value) {
    this.volume = value;
    this.resource?.volume?.setVolumeLogarithmic(value / 100);
  }

  nowPlaying() {
    const t = this.queue.current;
    if (!t) return embed('재생 중인 노래가 없습니다', null, COLOR.ink);
    const position = this.resource?.playbackDuration ? `${duration(this.resource.playbackDuration / 1000)} / ` : '';
    const e = embed(t.title, `${position}${duration(t.seconds)} · 신청 <@${t.by}>${this.queue.items.length ? ` · 대기 ${this.queue.items.length}곡` : ''}`);
    if (t.type === 'web' && t.url) e.setURL(t.url);
    if (t.image) e.setThumbnail(t.image);
    return e;
  }

  say(payload) {
    this.text.send({ ...payload, allowedMentions: { parse: [] } }).catch((e) => console.error('[음악] 메시지 전송 실패', e.message));
  }

  destroy() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.idleTimer);
    clearTimeout(this.aloneTimer);
    this.queue.clear();
    this.source?.stop();
    this.audio.stop(true);
    if (this.connection.state.status !== V.Destroyed) this.connection.destroy();
    if (players.get(this.guild.id) === this) players.delete(this.guild.id);
  }
}

export function register(client) {
  client.on(Events.VoiceStateUpdate, (before, after) => {
    const p = players.get(after.guild.id);
    if (!p) return;
    if (after.id === client.user.id) {
      if (!after.channelId) return p.destroy();
      p.channelId = after.channelId;
    }
    const channel = after.guild.channels.cache.get(p.channelId);
    const alone = !channel?.members.some((m) => !m.user.bot);
    clearTimeout(p.aloneTimer);
    if (alone) p.aloneTimer = setTimeout(() => p.destroy(), settings(after.guild.id).aloneMinutes * 60_000);
  });
}
