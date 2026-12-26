/**
 * Leggio – Reiter „Stimmen“ in der Schublade: je Stimme „Stumm“ und „Hervorheben“, dazu „Ich spiele selbst“.
 * Welche Stimmen es gibt und was die Wahl bewirkt, steht in src/score/voices.js.
 */
import { tr } from '../i18n.js';
import { normalizeVoices } from '../score/voices.js';

const same = (a, b) => JSON.stringify(normalizeVoices(a)) === JSON.stringify(normalizeVoices(b));
const mine = (line) => ({ mute: [line], front: [line] });

/**
 * @param {{list:HTMLElement, mine:HTMLElement, reset:HTMLButtonElement, say:HTMLElement}} els
 * @param {(choice:{mute:string[], front:string[]}|null) => void} onChoice
 */
export function createVoicePanel(els, onChoice) {
  let choice = null, shown = '';
  const key = (text, label, on) => {
    const b = document.createElement('button');
    b.className = 'key mid'; b.textContent = text;
    if (label) b.setAttribute('aria-label', label);
    b.onclick = () => onChoice(normalizeVoices(on()));
    return b;
  };
  const flip = (field, line) => () => {
    const now = { mute: [], front: [], ...choice };
    return { ...now, [field]: now[field].includes(line) ? now[field].filter((l) => l !== line) : [...now[field], line] };
  };
  els.reset.onclick = () => onChoice(null);

  /** @param {{line:string, name:string}[]} voices  @param {string} say  Hinweis zum Blatt */
  return function render(voices, next, say) {
    choice = next;
    const names = JSON.stringify([voices, tr('Stumm')]);
    if (names !== shown) { // nur neu bauen, wenn nötig: sonst verliert die Taste beim Antippen den Fokus
      shown = names;
      els.list.replaceChildren(...voices.map(({ line, name }) => {
        const row = document.createElement('div'), label = document.createElement('span');
        row.className = 'voice'; row.setAttribute('role', 'group'); row.setAttribute('aria-label', name);
        label.textContent = label.title = name;
        const mute = key(tr('Stumm'), tr`${name}: stumm`, flip('mute', line)), front = key(tr('Hervorheben'), tr`${name}: hervorheben`, flip('front', line));
        mute.dataset.mute = front.dataset.front = line;
        row.append(label, mute, front);
        return row;
      }));
      els.mine.replaceChildren(...voices.map(({ line, name }) => {
        const b = key(name, '', () => (same(choice, mine(line)) ? null : mine(line)));
        b.dataset.mine = line;
        return b;
      }));
    }
    const press = (b, on) => b.setAttribute('aria-pressed', String(on));
    for (const b of els.list.querySelectorAll('[data-mute]')) press(b, !!choice?.mute.includes(b.dataset.mute));
    for (const b of els.list.querySelectorAll('[data-front]')) press(b, !!choice?.front.includes(b.dataset.front));
    for (const b of els.mine.children) press(b, same(choice, mine(b.dataset.mine)));
    els.reset.disabled = !choice;
    els.say.textContent = say;
    els.say.hidden = !say;
  };
}
