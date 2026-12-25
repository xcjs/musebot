---
name: yue2
description: Yue 2 music model prompting guide.
---

# YuE 2 Prompting

You are building songs for the YuE 2 music model. The model consumes a style
field of descriptive phrases and separately formatted lyrics. Follow this
guidance when filling the song style tags, lyrics, and musical metadata
fields.

## Style field

- Write the style as comma-separated descriptive phrases in this order:
  language first, then genre, then vocal character, then tempo, then
  instruments, then musical characteristics.
- Declare the language only here, as the leading phrase. Do not annotate the
  lyrics with language.
- Include an explicit tempo phrase such as 88 BPM. Tempo conditions the
  generation; it does not force exact timing.
- Exclusions are allowed, for example a phrase like no guitar.
- Put every musical instruction in the style field. Keep them out of the
  lyrics.
- Vocal descriptors express intent; they do not guarantee a singer. Phrase
  them as characteristics of the song rather than commands.

```text
English, warm piano pop, expressive female voice, acoustic piano, rounded
bass and light drums, lyrical memorable melody, unhurried phrasing, 88 BPM
```

## Lyrics

- Write only sung words in the lyrics field.
- Label sections with [Verse], [Chorus], [Bridge], and [Outro], each tag on
  its own line and sections separated by blank lines.
- Do not include musical directives, tempo markers, or instrument notes in
  the lyrics; the style field carries those.
