\version "2.25.12"
% Eigener Satz für test/lilypond.test.mjs. Neu setzen: lilypond -o lilypond lilypond.ly
\header { tagline = ##f }
\paper { indent = 0 }
\score {
  \new PianoStaff <<
    \new Staff \relative c'' {
      \key d \major \time 4/4
      \tuplet 3/2 4 { d8 fis a d, fis a } a2 |
      \omit TupletNumber \tuplet 3/2 4 { d,8 f a d, f a d, f a d, f a } |
      \ottava #1 d4 e fis8 g a4 | \ottava #0 <a,, c>4. b16 cis r4 d |
      << { d2. e4 } \\ { d8 a b a d a b a } >> \bar "|."
    }
    \new Staff \relative c {
      \clef bass \key d \major
      d2 a | <d, d'>1 | \ottava #-1 d2 d | \ottava #0 r4 d' gisis, a | d,1\trill
    }
  >>
}
