/**
 * Leggio – Reiter „Stimmen“ in der Schublade: je Stimme „Stumm“, „Hervorheben“ und „Ausblenden“, dazu „Ich spiele selbst“.
 * Welche Stimmen es gibt und was die Wahl bewirkt, steht in src/score/voices.js.
 */
import { marked, tr } from '../i18n.js';
import { normalizeVoices } from '../score/voices.js';

/** Feld der Wahl → Überschrift, Zeichen aus und an */
const SWITCHES = [
  ['mute', marked('Stumm'), marked('{0}: stumm'), 'sound', 'mute'],
  ['front', marked('Hervorheben'), marked('{0}: hervorheben'), 'marker', 'marker'],
  ['hide', marked('Ausblenden'), marked('{0}: ausblenden'), 'eye', 'hidden'],
];
const isMine = (choice, line) => String(choice?.mute) === line && String(choice?.front) === line;

/**
 * @param {{list:HTMLElement, mine:HTMLElement, reset:HTMLButtonElement, hiding:HTMLElement, say:HTMLElement}} els
 * @param {(choice:{mute:string[], front:string[], hide:string[]}|null) => void} onChoice
 */
export function createVoicePanel(els, onChoice) {
  let choice = null, shown = '';
  const key = (text, on) => {
    const b = document.createElement('button');
    b.className = 'key mid'; b.textContent = text;
    b.onclick = () => onChoice(normalizeVoices(on()));
    return b;
  };
  const flip = (field, line) => () => {
    const now = { mute: [], front: [], hide: [], ...choice };
    return { ...now, [field]: now[field].includes(line) ? now[field].filter((l) => l !== line) : [...now[field], line] };
  };
  els.reset.onclick = () => onChoice(null);

  /** @param {{line:string, name:string}[]} voices  @param {boolean} hiding  Zeilen lassen sich ausblenden  @param {string} say  Hinweis zum Blatt */
  return function render(voices, next, hiding, say) {
    choice = next;
    const names = JSON.stringify([voices, hiding, tr('Stumm')]);
    if (names !== shown) { // nur neu bauen, wenn nötig: sonst verliert die Taste beim Antippen den Fokus
      shown = names;
      const switches = SWITCHES.filter(([field]) => hiding || field !== 'hide');
      const head = document.createElement('div');
      head.className = 'voice head'; head.setAttribute('aria-hidden', 'true'); // jede Taste nennt sich selbst
      head.append(document.createElement('span'), ...switches.map(([, title]) => { const s = document.createElement('span'); s.textContent = tr(title); return s; }));
      els.list.replaceChildren(head, ...voices.map(({ line, name }) => {
        const row = document.createElement('div'), label = document.createElement('span');
        row.className = 'voice'; row.setAttribute('role', 'group'); row.setAttribute('aria-label', name);
        label.textContent = label.title = name;
        row.append(label, ...switches.map(([field, title, said]) => {
          const b = key('', flip(field, line));
          b.innerHTML = '<svg class="i" aria-hidden="true"><use/></svg>';
          b.title = tr(title); b.setAttribute('aria-label', tr(said, name));
          b.dataset[field] = line;
          return b;
        }));
        return row;
      }));
      els.list.style.setProperty('--switches', switches.length);
      els.hiding.hidden = !hiding;
      els.mine.replaceChildren(...voices.map(({ line, name }) => {
        const b = key(name, () => ({ hide: choice?.hide.filter((l) => l !== line), ...(!isMine(choice, line) && { mute: [line], front: [line] }) }));
        b.dataset.mine = line;
        return b;
      }));
    }
    const press = (b, on) => b.setAttribute('aria-pressed', String(on));
    for (const [field, , , off, lit] of SWITCHES) {
      for (const b of els.list.querySelectorAll(`[data-${field}]`)) {
        const on = !!choice?.[field].includes(b.dataset[field]);
        press(b, on);
        b.querySelector('use').setAttribute('href', `#i-${on ? lit : off}`);
        if (field === 'hide') b.disabled = !on && voices.every((v) => v.line === b.dataset.hide || choice?.hide.includes(v.line)); // die letzte bleibt stehen
      }
    }
    for (const b of els.mine.children) press(b, isMine(choice, b.dataset.mine));
    els.reset.disabled = !choice;
    els.say.textContent = say;
    els.say.hidden = !say;
  };
}
