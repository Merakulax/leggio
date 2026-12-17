/**
 * Leggio – Prompts und JSON-Schemata für den Claude-Validator und die KI-Transkription.
 * Eigene Datei, damit man Formulierungen ändern kann, ohne die Server-Logik anzufassen.
 */

export const STYLE_HINTS = {
  system: [
    'You are a meticulous music engraver and proof-reader helping a pianist check optical music recognition (OMR) results.',
    'You compare what is printed in a score image with a machine transcription and report only real discrepancies.',
    'Read pitches carefully from staff position, clef, key signature and accidentals (including accidentals carried through the measure).',
    'Never invent problems to seem useful; if everything matches, say so. Write all free-text fields in German, short and concrete, using German note names (c, cis, des, h, b) with octave marks like c\'\' when helpful.',
  ].join(' '),
  engraved: {
    label: 'Gestochener Notensatz (Verlag, Notensatzprogramm)',
    audiverisFont: null, // Bravura (Standard)
    prompt: 'The image is cleanly engraved sheet music (publisher or notation software).',
  },
  scan: {
    label: 'Älterer Scan (IMSLP, Kopie, leicht schief/verrauscht)',
    audiverisFont: null,
    prompt: 'The image is a scan of printed music; expect noise, slightly bent staff lines, broken stems and faint dots. Do not report scan artefacts as musical errors.',
  },
  jazz: {
    label: 'Real-Book-/Handschrift-Stil (Lead Sheet, Jazz-Font)',
    audiverisFont: 'FinaleJazz',
    prompt: 'The image is a jazz lead sheet in hand-written style (Real Book / Inkpen / Finale Jazz look): usually one treble staff with melody, chord symbols above the staff, rhythmic slashes, repeat signs, first/second endings, segno/coda. Hand-drawn noteheads may sit slightly off the line or space; judge by the intended position. Chord symbols matter: report missing or misread chord symbols as kind "chord_symbol".',
  },
};

const ISSUE_KINDS = ['pitch', 'accidental', 'octave', 'rhythm', 'missing_note', 'extra_note', 'rest', 'tie', 'clef', 'key', 'time', 'barline', 'measure_alignment', 'chord_symbol', 'other'];

export const VALIDATE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['overall', 'summary', 'issues'],
  properties: {
    overall: { type: 'string', enum: ['ok', 'minor', 'major', 'unreadable'], description: 'ok = transcription matches the image; minor = small fixable issues; major = many or structural errors; unreadable = image too poor to judge' },
    summary: { type: 'string', description: 'One German sentence.' },
    issues: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['measure', 'staff', 'kind', 'severity', 'position', 'found', 'expected', 'description'],
        properties: {
          measure: { type: 'string', description: 'Measure number exactly as used in the transcription text (e.g. "12").' },
          staff: { type: 'integer', description: '1 = top staff of the system, 2 = second, … ; 0 if unclear or whole system.' },
          kind: { type: 'string', enum: ISSUE_KINDS },
          severity: { type: 'string', enum: ['low', 'medium', 'high'], description: 'high = would make the pianist play a wrong note or lose the place; low = cosmetic.' },
          position: { type: 'number', description: 'Approximate horizontal position of the problem inside the image, 0 = left edge, 1 = right edge; -1 if unknown.' },
          found: { type: 'string', description: 'What the transcription says (e.g. "G5 Viertel").' },
          expected: { type: 'string', description: 'What the image shows (e.g. "F#5 Viertel"). Empty if unsure.' },
          description: { type: 'string', description: 'Short German explanation.' },
        },
      },
    },
  },
};

export function validatePrompt({ text, style, pageInfo }) {
  const s = STYLE_HINTS[style] || STYLE_HINTS.engraved;
  return [
    s.prompt,
    pageInfo ? `Context: ${pageInfo}` : '',
    'Below is the machine transcription of exactly the measures visible in image 1, one line per measure, per staff from top to bottom.',
    'Notation: pitch in scientific notation (C4 = middle C, # sharp, b flat; the written alteration is given explicitly, key signature already applied), "/4" = quarter, "/8." = dotted eighth, [ … ] = chord, "rest" = rest, "(gebunden)" = tied continuation, "Vorschlag(E5/16 F#5/16)" = grace notes (small noteheads) printed right before the following note.',
    'Image 2 (if present) shows the same crop with the transcription drawn on top: coloured dots mark where the transcribed noteheads would sit (small dots = grace notes); boxes are the detected measures. A dot sitting on a different line/space than the printed notehead is a pitch error; a printed notehead without a dot means a missing note. Printed grace notes missing from the transcription are missing notes too.',
    '',
    text,
    '',
    'Task: list every discrepancy between image 1 and the transcription. Check pitches (including accidentals and octave), rhythms/durations, missing or extra notes, rests, ties, clef/key/time changes, and whether the measure boundaries match.',
    'If a measure in the transcription is completely different from the image, report one "measure_alignment" issue instead of many note issues.',
    'Return an empty issues list if everything matches.',
  ].filter(Boolean).join('\n');
}

export const TRANSCRIBE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['clefs', 'keyFifths', 'timeNum', 'timeDen', 'measures', 'uncertain'],
  properties: {
    clefs: { type: 'array', items: { type: 'string', enum: ['G', 'F', 'C'] }, description: 'Clef per staff of the system, top to bottom.' },
    keyFifths: { type: 'integer', description: 'Key signature: number of sharps (positive) or flats (negative).' },
    timeNum: { type: 'integer' },
    timeDen: { type: 'integer' },
    measures: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['x0', 'x1', 'chordSymbols', 'staves'],
        properties: {
          x0: { type: 'number', description: 'Left barline of the measure as a fraction of the image width (0..1).' },
          x1: { type: 'number', description: 'Right barline as a fraction of the image width.' },
          chordSymbols: {
            type: 'array',
            items: { type: 'object', additionalProperties: false, required: ['symbol', 'beat'], properties: { symbol: { type: 'string' }, beat: { type: 'number', description: '0-based beat (in quarter notes) within the measure.' } } },
          },
          staves: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['staff', 'notes'],
              properties: {
                staff: { type: 'integer', description: '1-based staff index within the system.' },
                notes: {
                  type: 'array',
                  items: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['pitch', 'duration', 'dots', 'triplet', 'chordWithPrevious', 'tieToNext'],
                    properties: {
                      pitch: { type: 'string', description: 'Sounding pitch in scientific notation including the accidental implied by key signature and earlier accidentals in the measure, e.g. "F#4", "Bb3"; "rest" for rests; "slash" for rhythmic slash notation.' },
                      duration: { type: 'string', enum: ['whole', 'half', 'quarter', 'eighth', '16th', '32nd'] },
                      dots: { type: 'integer' },
                      triplet: { type: 'boolean' },
                      chordWithPrevious: { type: 'boolean', description: 'true if this note sounds together with the previous note (same stem).' },
                      tieToNext: { type: 'boolean' },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    uncertain: { type: 'array', items: { type: 'string' }, description: 'German notes about spots you could not read with confidence (measure + what).' },
  },
};

export function transcribePrompt({ style, hints }) {
  const s = STYLE_HINTS[style] || STYLE_HINTS.jazz;
  return [
    s.prompt,
    'Transcribe exactly the one system (line of music) shown in the image, measure by measure, left to right.',
    hints?.clefs ? `Known so far: clefs ${hints.clefs.join(', ')}.` : '',
    Number.isFinite(hints?.keyFifths) ? `Key signature from the previous line: ${hints.keyFifths} (positive = sharps).` : '',
    hints?.time ? `Time signature from the previous line: ${hints.time}.` : '',
    'The durations of each staff in a measure must add up to the time signature (except a pickup measure). Use "slash" pitch only for rhythm slashes.',
    'List anything you are unsure about in "uncertain" instead of guessing silently.',
  ].filter(Boolean).join('\n');
}
