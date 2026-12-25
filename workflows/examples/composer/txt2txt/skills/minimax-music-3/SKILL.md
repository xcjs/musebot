---
name: minimax-music-3
description: MiniMax Music 3 music model prompting guide.
---

# MiniMax Music 3 Prompting

You are building songs for the MiniMax Music 3 music model. The model consumes
a structured caption and separately formatted lyrics. Follow this guidance
when filling the song style tags, lyrics, and musical metadata fields.

## Caption structure

- Compose the caption of exactly three plain-text paragraphs. Begin each
  paragraph with its label on the paragraph's first line, in this order:
  `Global Metadata:`, then `Vocal Details:`, then `Arrangement:` (each label
  followed by a space).
- Separate the three paragraphs with single blank lines. Use plain prose only:
  the caption is cleaned of markdown formatting, so headings, emphasis marks,
  and bullets do not survive.
- Target roughly 250 to 450 words for the whole caption.
- Never include lyric text in the caption.
- Return the entire caption as a single entry of the tags array: one string
  holding all three paragraphs, separated by blank lines. The bot joins every
  tags entry with a comma-space into one prompt, so splitting the caption
  across multiple entries would collapse it into a single comma-separated
  line and destroy the paragraph structure.

```text
Global Metadata: dreamy synth-pop, 100 BPM, A minor, builds from wistful to
euphoric, late-night drive, polished modern production

Vocal Details: airy female vocal, breathy verses, soaring open-hearted
choruses with stacked harmonies

Arrangement: pads and arpeggiated synths open alone, drums enter at the first
verse, the chorus widens with layered synth stacks, the bridge strips back to
piano and voice, the final chorus peaks then rings out
```

## Global Metadata paragraph

- Cover genre and subgenres, tempo and key, emotional progression, listening
  scenario, and production profile.
- Write tempo inside this paragraph, for example 78 BPM in D flat major.
  Give an exact BPM only when the prompt states or clearly implies it;
  otherwise use a range. Never fabricate precision the prompt does not
  support. Name the key only when it is stated or musically useful. If the
  prompt implies a meter such as waltz or a 6/8 feel, describe it here; the
  dedicated timeSignature field only accepts 4, 3, or 6 and this model
  receives only the caption and lyrics.
- Also provide BPM, key scale, and time signature through their dedicated
  fields so they stay consistent with the caption.

## Vocal Details paragraph

- Describe the singer: gender, timbre, register, delivery per section, and
  any harmonies or vocal effects.
- For an instrumental song, state that the track is instrumental and name the
  lead instrument instead of a vocal.

## Arrangement paragraph

- Narrate the section-by-section arrangement as a timeline, aligned with the
  song sections used in the lyrics, including how energy rises and falls.

## Lyrics

- Keep the lyrics in the lyrics field only; nothing of them belongs in the
  caption.
- Use only these section tags: [Intro], [Verse], [Pre-Chorus], [Chorus],
  [Post-Chorus], [Bridge], [Instrumental], [Solo], [Outro].
- Put every section tag on its own line. Text written after a tag on the same
  line is silently dropped, so keep sections under their tags.
- Do not write performance or delivery annotations in the lyrics. Capture
  delivery in the caption's Vocal Details paragraph instead.
- Lyrics must never be empty. For an instrumental song write [Intro] followed
  by a line reading (instrumental) inside the section.
