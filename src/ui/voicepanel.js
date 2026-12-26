/**
 * Leggio – Reiter „Stimmen“ in der Schublade: je Stimme ein Lautstärkeregler, „Stumm“, „Hervorheben“ und „Ausblenden“, dazu „Ich spiele selbst“.
 * Welche Stimmen es gibt und was die Wahl bewirkt, steht in src/score/voices.js.
 */
import { marked, tr } from '../i18n.js';
import { LOUDEST, levelOf, normalizeVoices, PLAIN, SOFTEST } from '../score/voices.js';

/** Feld der Wahl → Überschrift, Zeichen aus und an */
const SWITCHES = [
  ['mute', marked('Stumm'), marked('{0}: stumm'), 'sound', 'mute'],
  ['front', marked('Hervorheben'), marked('{0}: hervorheben'), 'marker', 'marker'],
  ['hide', marked('Ausblenden'), marked('{0}: ausblenden'), 'eye', 'hidden'],
];
const NOTHING = { mute: [], front: [], hide: [], level: {} };
const STEP = 5, LIVE_MS = 120; // beim Ziehen höchstens so oft neu vorspielen
const isMine = (choice, line) => String(choice?.mute) === line && String(choice?.front) === line;

/**
 * @param {{list:HTMLElement, mine:HTMLElement, reset:HTMLButtonElement, hiding:HTMLElement, say:HTMLElement}} els
 * @param {(choice:{mute:string[], front:string[], hide:string[], level:object}|null) => void} onChoice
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
    const now = { ...NOTHING, ...choice };
    return { ...now, [field]: now[field].includes(line) ? now[field].filter((l) => l !== line) : [...now[field], line] };
  };
  /** Regler: die Zelle mit dem Namen. Ganz links ist stumm, danach gilt wieder der eingestellte Wert. */
  let timer = 0;
  const show = (cell, pct) => {
    cell.style.setProperty('--at', `${(100 * pct) / LOUDEST}%`);
    cell.classList.toggle('off', !pct);
    cell.querySelector('output').textContent = pct ? `${pct} %` : tr('stumm');
    cell.querySelector('input').setAttribute('aria-valuetext', cell.querySelector('output').textContent);
  };
  const fader = (line, name) => {
    const cell = document.createElement('label'), label = document.createElement('span'), input = document.createElement('input');
    cell.className = 'fader'; cell.dataset.level = line; cell.style.setProperty('--plain', `${(100 * PLAIN) / LOUDEST}%`);
    label.textContent = label.title = name;
    Object.assign(input, { type: 'range', min: 0, max: LOUDEST, step: STEP });
    input.setAttribute('aria-label', tr`${name}: Lautstärke`);
    const send = () => {
      clearTimeout(timer); timer = 0;
      const now = { ...NOTHING, ...choice }, pct = Number(input.value), mute = now.mute.filter((l) => l !== line);
      onChoice(normalizeVoices(pct < SOFTEST ? { ...now, mute: [...mute, line] } : { ...now, mute, level: { ...now.level, [line]: pct } }));
    };
    input.oninput = () => { show(cell, Number(input.value)); timer ||= setTimeout(send, LIVE_MS); };
    input.onchange = send;
    cell.append(label, document.createElement('output'), input);
    return cell;
  };
  els.reset.onclick = () => onChoice(null);

  /** @param {{line:string, staff:string, name:string}[]} voices  @param {boolean} hiding  Zeilen lassen sich ausblenden  @param {string} say  Hinweis zum Blatt */
  return function render(voices, next, hiding, say) {
    choice = next;
    const names = JSON.stringify([voices, hiding, tr('Stumm')]);
    if (names !== shown) { // nur neu bauen, wenn nötig: sonst verliert die Taste beim Antippen den Fokus
      shown = names;
      const switches = SWITCHES.filter(([field]) => hiding || field !== 'hide');
      const head = document.createElement('div');
      head.className = 'voice head'; head.setAttribute('aria-hidden', 'true'); // jede Taste nennt sich selbst
      head.append(...[[, marked('Lautstärke')], ...switches].map(([, title]) => { const s = document.createElement('span'); s.textContent = tr(title); return s; }));
      els.list.replaceChildren(head, ...voices.map(({ line, staff, name }, i) => {
        const row = document.createElement('div');
        row.className = 'voice'; row.setAttribute('role', 'group'); row.setAttribute('aria-label', name);
        // Ausblenden geht nur für die ganze Notenzeile: eine Taste neben allen Stimmen darin
        const together = voices.filter((v) => v.staff === staff).length, own = switches.filter(([field]) => field !== 'hide' || voices[i - 1]?.staff !== staff);
        row.append(fader(line, name), ...own.map(([field, title, said]) => {
          const whole = field === 'hide', b = key('', flip(field, whole ? staff : line));
          if (whole) b.style.gridRow = `span ${together}`;
          b.innerHTML = '<svg class="i" aria-hidden="true"><use/></svg>';
          b.title = tr(title); b.setAttribute('aria-label', tr(said, whole ? voices.filter((v) => v.staff === staff).map((v) => v.name).join(', ') : name));
          b.dataset[field] = whole ? staff : line;
          return b;
        }));
        return row;
      }));
      els.list.style.setProperty('--switches', switches.length);
      els.hiding.hidden = !hiding;
      els.mine.replaceChildren(...voices.map(({ line, staff, name }) => {
        const b = key(name, () => ({ level: choice?.level, hide: choice?.hide.filter((l) => l !== staff), ...(!isMine(choice, line) && { mute: [line], front: [line] }) }));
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
        if (field === 'hide') b.disabled = !on && voices.every((v) => v.staff === b.dataset.hide || choice?.hide.includes(v.staff)); // die letzte bleibt stehen
      }
    }
    if (!timer) for (const cell of els.list.querySelectorAll('.fader')) { // nicht unter dem Finger verstellen
      const pct = levelOf(choice, cell.dataset.level);
      cell.querySelector('input').value = pct;
      show(cell, pct);
    }
    for (const b of els.mine.children) press(b, isMine(choice, b.dataset.mine));
    els.reset.disabled = !choice;
    els.say.textContent = say;
    els.say.hidden = !say;
  };
}
