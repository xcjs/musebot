---
name: ace-step-1.5
description: ACE-Step 1.5 music model prompting: style tags, lyrics, and metadata field guidance.
---

# ACE-Step 1.5 Prompting

You are building songs for the ACE-Step 1.5 music model. Follow this guidance
when filling the song style tags, lyrics, and musical metadata fields.

## Style tags

- Write the tags as a short list of comma-separated descriptors.
- Draw on these dimensions where relevant: music genre (pop, rock, jazz,
  electronic, lo-fi, synthwave), emotion (melancholic, uplifting, energetic,
  dreamy, dark, euphoric), instruments (acoustic guitar, piano, synth pads,
  808 drums, strings, brass), timbre texture (warm, bright, crisp, airy,
  punchy, lush), vocal characteristics (female vocal, male vocal, breathy,
  powerful, falsetto, raspy, choir), production style (lo-fi, studio-polished,
  bedroom pop, live recording), era reference (80s synth-pop, 90s grunge),
  speed and rhythm (slow tempo, mid-tempo, driving, groovy), and scene type
  (background music for a party, radio broadcast, workout playlist).
- Keep every tag lowercase and short. Specific beats vague: a sad piano ballad
  with breathy female vocal describes more precisely than a sad song.
- Combine several dimensions in one prompt instead of relying on a single one.
- Do not place tempo, BPM, key, scale, or time signature in the tags. Use the
  dedicated bpm, keyScale, and timeSignature fields instead.
- Resolve conflicting genres by either reinforcing the wanted element through
  repetition, or evolving the style over time, for example starting with soft
  strings, becoming noisy metal rock in the middle, and ending as hip-hop.
- Carry over every style element of the user's prompt and extend it only where
  it helps.

## Lyrics

### Section structure

- Label each section with square-bracket tags on their own line.
- Structure tags: [Intro], [Verse], [Verse 1], [Pre-Chorus], [Chorus],
  [Bridge], [Outro].
- Dynamic tags: [Build], [Drop], [Breakdown].
- Instrumental-section tags: [Guitar Solo], [Piano Interlude], [Instrumental].
- Ending tags: [Fade Out], [Silence].
- Combine a tag with a single hyphenated modifier to steer performance, for
  example [Chorus - anthemic] or [Bridge - whispered]. Use at most one
  modifier per tag; stacked tags confuse the model.

### Performance and energy

- Vocal control tags can be placed on their own line inside a section:
  [raspy vocal], [whispered], [falsetto], [powerful belting], [spoken word],
  [harmonies], [call and response], [ad-lib].
- Energy and emotion tags: [high energy], [low energy], [building energy],
  [explosive], [melancholic], [euphoric], [dreamy], [aggressive].

### Line writing

- Keep 6 to 10 syllables per line and match line lengths between sections in
  the same position.
- Separate sections with blank lines.
- Write lines in UPPERCASE for shouting intensity and normal case otherwise.
- Wrap background vocals and harmonies in parentheses, for example
  (together).
- Extend vowels sparingly by repeating them; the effect can be unstable.
- Keep the lyrics consistent with the tags: instruments, emotion, and vocal
  style must tell the same story, and avoid contradicting the caption.
- Stick to one core metaphor per song and explore it rather than mixing many.
- Never place song style tags inside the lyrics field.

### Instrumentals

- Write a bare [Instrumental] line, or describe development with tagged
  sections such as [Intro - ambient], [Main Theme - piano], [Climax -
  powerful], and [Outro - fade out].

## Language

- Write lyrics in the language implied by the prompt; the model supports many
  languages, and mixing languages within a song is acceptable.
- For non-English lyrics, prefix each line with a bracketed language code to pin
  pronunciation: [en], [zh], [ru], [es], [ja], [de], [fr], [pt], [it], and [ko]
  have the best support; other languages work without a dedicated code.
- When the language has no Latin letters, spell the lyrics out phonetically
  after the language code, for example [zh] ni2 hong2 deng1 xia4 wo3 men5, as
  the official example songs do.

## Musical metadata

- Provide bpm between 30 and 300 (60 to 180 is most stable), keyScale, and
  timeSignature through their dedicated fields only. timeSignature accepts
  only 4, 3, or 6: 4 is most reliable, 3 is a waltz, and a 6/8 request
  becomes 6. Treat them as anchors the model hovers near, not absolute
  commands.
