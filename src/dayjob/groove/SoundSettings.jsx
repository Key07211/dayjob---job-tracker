import { Check } from 'lucide-react';
import { useI18n } from '../../i18n.jsx';
import { KEY_WINDOWS, WAVE_STYLES, prefs, usePrefs, useTheme } from './prefs.js';
import { playHello, previewTune } from './sound.js';
import { appName, canFollow, setFollow, useNowPlaying } from './music.js';
import { Columns, Group, Row, Segments, SwitchRow } from '../settings/controls.jsx';
import { WaveArt } from '../settings/art.jsx';

const TUNES = [['auto', '跟随主题', 'With the theme'], ['dew', '晨露', 'Dew'], ['canon', '卡农', 'Canon']];
const WAVE_NAMES = { beam: ['光柱', 'Light bars'], dots: ['点阵', 'Dots'], flow: ['流光', 'Soft line'] };

// Sound and music, kept on this computer: cue sounds, the sidebar's tune and how often its keys sound, and
// following a music app.
export function SoundSettings() {
  const { t } = useI18n();
  const groove = usePrefs();
  const theme = useTheme();
  const { track } = useNowPlaying();
  const playing = groove.followMusic && track;
  const app = playing ? appName(track.app, t) : '';
  return (
    <div className="set-stack" data-guide="sound">
      <Columns>
        <Group>
          <SwitchRow checked={groove.sound} onChange={event => { const on = event.target.checked; prefs.set({ sound: on }); if (on) playHello(); }} label={t('提示音', 'Sounds')}
            tip={t('落分、开始抓取和按侧栏时弹一个音，一次只响一个。', 'A note when a score lands, a search starts or you press a sidebar key, one at a time.')} />
          {canFollow ? <SwitchRow checked={groove.followMusic} onChange={event => { const on = event.target.checked; prefs.set({ followMusic: on }); setFollow(on, { gesture: true }); }} label={t('跟随音乐', 'Follow music')}
            sub={playing ? `${track.title}${track.artist ? ` · ${track.artist}` : ''}${app ? ` · ${app}` : ''}` : null}
            tip={t('音乐软件放歌时，唱片机显示歌名并跟着转，每页顶部的声浪跟着音乐起伏，提示音也会放轻。网页里的声音不算。声音只在本机分析，不录音。',
              'While a music app plays, the record player shows the song and turns with it, the wave across the top of each page moves with the music and cues play softer. Sound from web pages does not count. The sound is analysed on this computer only and never recorded.')} /> : null}
        </Group>
        <Group>
          <Row label={t('琴键音效', 'Key sounds')} tip={t('每个琴键有自己固定的一小段乐句，都在中低音区，越高的音越轻。晨露是清脆的玻璃钢琴，卡农是用毛毡钢琴弹的帕赫贝尔《卡农》八个和弦，从上到下按一遍就是卡农的旋律。跟随主题时白天用晨露，黑夜用卡农。点一下可以试听。',
            'Each key has its own short phrase, in the low and middle range, with higher notes played quieter. Dew is a crisp glass piano; Canon is the eight chords of Pachelbel\'s Canon on a felt piano, whose top notes, key after key, are its melody. With the theme, days play Dew and nights Canon. Pick one to hear it.')}>
            <Segments label={t('琴键音效', 'Key sounds')} value={groove.tune} options={TUNES.map(([value, zh, en]) => [value, t(zh, en)])} onChange={tune => { prefs.set({ tune }); previewTune(tune, theme); }} />
          </Row>
          <Row label={t('按键间隔', 'Key gap')} tip={t('连点侧栏时，这段时间里只有第一下出声，页面照常切换。', 'Clicking sidebar keys quickly, only the first in this time sounds; the pages still switch.')}>
            <Segments label={t('按键间隔', 'Key gap')} value={groove.keyWindow} options={KEY_WINDOWS.map(ms => [ms, `${ms / 1000} s`])} onChange={keyWindow => prefs.set({ keyWindow })} />
          </Row>
        </Group>
      </Columns>
      {canFollow && groove.followMusic ? (
        <Group title={t('声浪样式', 'Wave style')} tip={t('光柱从低音到高音排开、带回落的顶点和倒影；点阵像老式音响的电平灯；流光是一条从中间向两边起伏的柔光线。',
          'Light bars run from bass to treble, with falling caps and a reflection; dots light up like an old hi-fi meter; the soft line rises and falls out from the middle.')}>
          <div className="set-tiles set-inset" role="group" aria-label={t('声浪样式', 'Wave style')}>
            {WAVE_STYLES.map(value => (
              <button key={value} type="button" className="set-pick" aria-pressed={groove.waveStyle === value} onClick={() => prefs.set({ waveStyle: value })}>
                <span className="set-pick-box"><WaveArt kind={value} /></span><strong>{t(...WAVE_NAMES[value])}</strong>
                <span className="set-ring">{groove.waveStyle === value ? <Check size={16} strokeWidth={3.5} /> : null}</span>
              </button>
            ))}
          </div>
        </Group>
      ) : null}
    </div>
  );
}
