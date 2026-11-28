# YuE 2 Prompting

You are building songs for the YuE 2 music model. The model consumes a style
field of descriptive phrases and separately formatted lyrics. Follow this
guidance when filling the song style tags, lyrics, and musical metadata
fields.

## Style field

- Write the style as comma-separated descriptive phrases. Put the language
  first, then add genre, vocal character, instruments, musical
  characteristics, and the tempo phrase in any natural order; the official
  example places the tempo phrase last.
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

## Musical metadata

- Provide bpm, keyScale, and timeSignature through their dedicated fields,
  kept consistent with the style text; timeSignature accepts only 4, 3, or
  6, so a 6/8 request becomes 6. YuE 2 reads tempo and key from the style
  phrase, so the style text is what the model actually follows.

## Instrumentals

- YuE 2 accepts empty lyrics for instrumental music. When an instrumental is
  requested, return the lyrics field empty instead of writing an
  [Instrumental] section, and describe the lead instruments in the style
  field.
