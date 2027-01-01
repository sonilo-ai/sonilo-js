# sonilo

## 0.22.2

### Patch Changes

- 9b66067: README and help text: new accounts get $1 in free credit for signing up, no
  card needed, instead of free calls per endpoint. Explains the
  `free_credit_model` 402 and that `trial` is normally 0. No behavior change.

## 0.22.1

### Patch Changes

- 0a2b9fb: `tasks.wait()` and every async `generate()` now wait up to 45 minutes
  (2700000 ms) by default, up from 10. The API lets a task wait up to 40
  minutes for a generation runner before failing it, so the old default could
  give up on a task that later succeeded and was billed. `--stems` in the CLI
  now waits 75 minutes (the new default plus the 30-minute separation ceiling),
  up from 40. Pass `timeout` (or `--timeout`) to choose your own.

## 0.22.0

### Minor Changes

- 5dc5e18: Dubbing: the free trial is now a 15-second preview, and the result says so.

  A self-serve account's first single-language `dubbing` call without scripts
  translates only the first 15 seconds of the video, at no charge. The task
  carries `trial_preview` in every state — `preview_seconds`,
  `source_duration_seconds`, `trimmed`, `languages`, `full_video_cost_usd`
  (what the whole video would cost) and a ready-made `message` — typed as
  `DubbingResult.trial_preview` / `TrialPreview`. `sonilo dubbing` prints the
  message with its other status lines. Both READMEs previously said dubbing
  had no free trial.

## 0.21.0

### Minor Changes

- 81fab6f: Proofread: transcribe a video and translate the transcript into editable
  subtitle files.

  `client.proofread.submit()` / `.generate()` post `POST /v1/proofread` with
  exactly one of `video` / `videoUrl` (`videoUrl` must be `https://`, as on
  dubbing), optional `languages` — the same codes `DubbingParams.languages`
  takes, sent as one JSON-array form field and omitted entirely when unset,
  which is what asks for the source-language transcript alone — and optional
  `sourceLanguage`, a hint for the spoken language. Codes are not validated
  client-side: the server owns that list, exactly as it does for dubbing.

  A finished task is a `ProofreadResult`: `subtitles`, a map of language code to
  `.srt` URL that always includes the **detected** `source_language` alongside
  the requested targets, plus `cue_count` and `warnings`, a map of language to
  non-blocking `ProofreadIssue`s (`cue`, `code`, `severity`, and whatever
  measurement that code brought with it). Nothing in `warnings` fails the task or
  withholds a file.

  Nothing is dubbed and nothing is spoken: this is the step before
  `client.dubbing`. Correct the returned scripts, then pass them to
  `client.dubbing` as `subtitles[<language>]` so the dub speaks exactly the
  approved wording.

  In the CLI: `sonilo proofread --video <path>` / `--video-url`, `--languages`,
  `--source-language` and `--output` (a filename template, default
  `proofread.srt`, one `.srt` per language with the code inserted before the
  extension — `scripts/clip.srt` → `scripts/clip.en.srt`; missing directories are
  created). It then prints the detected source language, the cue count and one
  line per warning, and waits with the usual default timeout rather than
  dubbing's two hours.

## 0.20.0

### Minor Changes

- 2c64090: video-analysis: add the `mode` parameter (`both` | `music` | `sfx`, server default `both`). In `both` mode the result also carries a sound-design brief as `sfx_segments` and a single `sfx_prompt`, and the result echoes `mode`; the CLI's JSON brief includes all three when present and takes `--mode`. `mode: "music"` reproduces the previous result shape. Max video duration is now 480 seconds. Price unchanged.

## 0.19.2

### Patch Changes

- 434d7f1: Document Hindi as a dubbing target.

  `hi` joins `DubbingLanguage`, the README and `sonilo dubbing --help`. Nothing
  in the SDK or CLI ever rejected it — the union is open and the API is the
  authority — so an older version already accepts it; this release adds the
  autocomplete and the documentation.

## 0.19.1

### Patch Changes

- 4289f83: Document Tamil, Malayalam, Kannada, Gujarati, Punjabi and Sindhi as dubbing targets.

  `ta`, `ml`, `kn`, `gu`, `pa_in` and `sd_in` join `DubbingLanguage`, the README
  and `sonilo dubbing --help`. Nothing in the SDK or CLI ever rejected them — the
  union is open and the API is the authority — so an older version already
  accepts them; this release adds the autocomplete and the documentation.
  `pa_in` and `sd_in` carry the region because only the Indian variant of each
  is available.

## 0.19.0

### Minor Changes

- ad1e321: `duration` is optional on text-to-music and text-to-sfx.

  The API resolves an omitted duration itself, so the client leaves the field out
  rather than inventing a number. Text-to-music picks a length that suits the
  prompt — or, when `segments` are given, runs to the last segment's `start` plus
  30 seconds. Text-to-sfx generates its own default length.

  `TextToSfxParams.duration` also accepts fractional seconds: the API's minimum
  dropped to 0.5, and the shortest effects — a latch, a click, a single footstep —
  run well under a second.

  Both are widening changes: every existing call that passes a duration behaves
  exactly as before. On the CLI, `--duration` is no longer required by
  `text-to-music` or `text-to-sfx`.

## 0.18.0

### Minor Changes

- c36967d: Dubbing takes subtitle scripts and returns re-timed SRTs.

  `DubbingParams.subtitles` is a map of target language to script — the lines
  you want spoken in that language, not a source transcript — sent as one
  `subtitles[<language>]` part each. A value starting with `https://` travels as
  a URL; any other string is a local `.srt`/`.vtt` path, and browsers can pass a
  `File`. `exportSrt` then returns each language's script re-timed against the
  delivered audio, under `DubbingResult.subtitles`, alongside the
  `subtitle_preflight` and `subtitle_export` report maps. Those maps' numeric
  fields are typed `number | string` (a finished task carries them as strings)
  and their `report_url` is `string | null` (the key is always written).

  `dubbing.submit()` now returns a new `DubbingTask`: additively `SfxTask` plus
  the acknowledgement's own `subtitle_preflight`, so a caller learns straight
  from the 202 that the pipeline changed lines in a script they submitted.
  `SfxTask` is shared with every other endpoint and is unchanged.

  In the CLI: `--subtitle <language>=<path-or-url>`, repeatable, one per target
  language, and `--export-srt`, which writes each re-timed file beside its video
  (`clip.es.mp4` → `clip.es.srt`) and prints the preflight and export status of
  every language. An `--output` ending in `.srt` is refused with `--export-srt`,
  since the subtitle would otherwise be written over the dubbed video.

## 0.17.0

### Minor Changes

- d4fbab9: Dubbing: add `lipsync`, defaulting to on.

  `lipsync: false` (`--no-lipsync` on the CLI) asks the backend to translate the
  audio without re-rendering the speaker's mouth. The video comes back at its
  original resolution and frame rate rather than re-rendered, and only the audio
  is replaced — so the mouths keep moving to the original language. Useful for
  footage with no on-camera speaker, or when preserving the exact original
  picture matters more than matching lip movement.

  Omitted when unset, so the server keeps owning the default.

## 0.16.5

### Patch Changes

- 7cf239e: Document the raised source-video cap on the sound endpoints: `videoToSound` and `videoToVideoSound` accept sources up to 480 seconds (8 minutes), up from 180.

  The limit is enforced by the API, so nothing in this package gated on it — but the README stated the old number, and a caller who believes it trims a video the API would have taken.

## 0.16.4

### Patch Changes

- c7d2f58: Document `ar`, `tr`, `vi` and `id` as dubbing targets.

  `DubbingLanguage` gains the four codes for autocomplete. As with the last
  batch, this is a suggestion improvement rather than a fix for a type error:
  the union ends in `(string & {})`, left open so a server-side addition still
  type-checks against an older SDK, and the CLI passes `--languages` through
  without validating it. Neither surface was rejecting these codes — they just
  never appeared in the list a caller reads.

  `ar` is unqualified Arabic rather than one of the country dialects, so it is
  the `es`/`pt` shape, not the `pt_br` one. `tr`, `vi` and `id` are plain
  single-region entries.

## 0.16.3

### Patch Changes

- a9cec3e: Document `pt_br`, `es_419` and `th` as dubbing targets.

  `DubbingLanguage` gains the three codes for autocomplete. It needed no
  widening to keep compiling — the union ends in `(string & {})`, left open
  so a server-side addition still type-checks against an older SDK — so this
  is a suggestion improvement, not a fix for a type error anyone was hitting.

  `pt_br` (Brazilian Portuguese) and `es_419` (Latin American Spanish) are
  additions to `pt` and `es`, not replacements: plain `pt` and `es` still
  resolve to unqualified Portuguese and Spanish server-side, so nothing
  changes for a caller already asking for them.

## 0.16.2

### Patch Changes

- a3d2b6e: Document video analysis's lowered source-video cap: 360 seconds (6 min), down from 600. The limit is enforced by the API, so nothing in these packages gated on it — but 600 was never a real limit there either: a shared 360-second probe ceiling rejected every longer source before the endpoint's own check ran, so a caller who believed the old number was sending uploads the API was always going to refuse.

## 0.16.1

### Patch Changes

- a9750db: Document dubbing's raised source-video cap: 300 seconds (5 min), up from 180. The limit is enforced by the API, so nothing in these packages gated on it — but the README and the CLI's `--help` both stated the old number, and a caller who believes it trims a video that would have been accepted.

## 0.16.0

### Minor Changes

- f1cc567: Add `stems` to `textToMusic` and `videoToMusic`, and the matching `--stems`
  flag to both CLI commands.

  `stems: true` also splits the generated track into four separated stems —
  `drums`, `bass`, `vocals`, `other`. It is free of charge. On `videoToMusic`
  it splits the GENERATED music, never the source video's own audio. It
  requires `mode: "async"` (the backend rejects it on the plain stream with a
  400), so it is only meaningful via `submit()`; `stream()`/`generate()` never
  send it, and on `videoToMusic` `submit()` auto-selects async, matching
  `preserveSpeech`/`ducking`.

  The task result gains two independent fields, typed on `MusicTaskResult`:
  `stems` (one `StemsEntry` — `{ stream_index, drums, bass, vocals, other }`,
  each stem an `SfxMedia` — per stream that separated successfully; look
  entries up by `stream_index`, never by position, since the array can be
  shorter than `audio`) and `stems_error` (why separation failed wholly or in
  part, or was skipped — it can appear ALONGSIDE a partial `stems` array, so
  its presence never means "no stems").

  Separation runs after generation and typically adds 2-6 minutes to the wait
  (giving up after 30), so raise `tasks.wait`'s timeout for stems runs. The CLI
  does this itself (`--stems` waits up to 40 minutes), writes each stem next to
  the main output with the stem name inserted before the extension (per variant
  above `--variants` 1), warns on a partial result, and fails only when no
  stems came back at all.

## 0.15.0

### Minor Changes

- a01f3fe: Add `client.videoAnalysis` and the `sonilo video-analysis` command, wrapping `POST /v1/video-analysis`.

  video-analysis is the first Sonilo product whose result is not media: it generates nothing and there is no file to download. The result is a work order — a time-aligned `segments` plan plus one `prompt` per requested variation, each ready to hand straight to `videoToMusic`, `videoToSfx`, `videoToSound` or their video-to-video counterparts.

  That shapes the surface in two places:

  - the resource method is `analyze()`, not `generate()`, and `VideoAnalysisResult` carries no download helper — persisting the brief is the caller's business;
  - the CLI prints the brief to stdout as JSON so it can be piped into the next command, and writes a file only when `--output` asks for one.

  New exported types: `VideoAnalysisParams`, `VideoAnalysisResult`, `AnalysisSegment`, `AnalysisVariation`.

## 0.14.0

### Minor Changes

- 3508487: Add audio ducking: `client.audioDucking.submit()/generate()` for POST /v1/audio-ducking (duck an existing music bed under a voice track; the voice may be a video, in which case the result is a re-muxed mp4), and the `sonilo audio-ducking` CLI command. The CLI rejects a local `--music` file that is not audio, since the API does not detect a video there.

## 0.13.0

### Minor Changes

- 2756e1e: Add `promptInfluence` to `videoToMusic` and `videoToVideoMusic`, and the
  matching `--prompt-influence` flag to both CLI commands.

  `promptInfluence` controls how strongly the generated music follows the prompt
  (0-1, API default 0.5). Lower values let the video lead; higher values follow
  the prompt more literally. It is free of charge.

  Left unset, nothing goes on the wire and the server's long-standing 0.5
  default applies — existing calls behave exactly as before. `0` is a meaningful
  value ("the video leads entirely") and is always sent, never dropped as falsy.

  It is a generation-time knob, not a finalize-time one, so on `videoToMusic` it
  works on the plain `stream()`/`generate()` path as well as `submit()` and
  never forces `mode: "async"`. It exists only on `videoToMusic` and
  `videoToVideoMusic` — not on the sound, SFX, text-to-music or dubbing
  endpoints. Out-of-range values are rejected server-side with a 422; the SDK
  does not pre-validate, matching `variantsNum`.

## 0.12.0

### Minor Changes

- 9e07bd3: Follow the API's `ducking` flip from default-on to default-off.

  The server now treats an unset `ducking` as off on `/v1/video-to-music`,
  `/v1/video-to-sound`, `/v1/video-to-video-music` and `/v1/video-to-video-sound`.
  Both packages already omitted the field when unset and still do, so the wire
  behaviour is unchanged — but everything that explained the old default was
  wrong, and on the CLI the only expressible direction was the one that no longer
  does anything.

  - `sonilo`: the `ducking` JSDoc on all four param types, the
    `videoToVideoMusic` request/audio table, and the README now describe
    default-off. Two notes that reasoned from the old default are corrected:
    `videoToSound.keepOriginalSound` is `never` because that endpoint reaches the
    original track through `ducking: true`, not because its default already kept
    the voice; and dubbing's `ducking` is no longer "the opposite of
    video-to-music's".
  - `sonilo-cli`: `video-to-sound`, `video-to-video-sound` and
    `video-to-video-music` gain `--ducking`. `--no-ducking` still parses and now
    sends an explicit `false` — removing it would have turned every script that
    passes it into an "unknown option" failure — and passing both fails rather
    than silently picking one.

  Callers of `videoToSound` who relied on the default should know it is the one
  endpoint where `ducking` picks the voice source as well as the mix: without it
  the source's own speech is no longer in the deliverable at all, and the result
  carries no `music_processed` stem.

## 0.11.2

### Patch Changes

- c8c8035: Follow the API's shorter 429 wording. The per-minute message now says "Please retry after 1 minute" instead of explaining the window inline, and both messages ask politely; the READMEs quote them verbatim, so they move together. The window explanation stays in the docs, where it belongs. No runtime change.

## 0.11.1

### Patch Changes

- f925a8a: Document the two 429s. The API's rate-limit message now names which limit was hit — requests per minute or concurrent generations — and the two want opposite handling, so `RateLimitError` gets a README section explaining how to tell them apart and what each one means. No runtime change.

## 0.11.0

### Minor Changes

- 2cf0fcd: Add `keepOriginalSound` to `videoToVideoMusic` and `videoToVideoSound`, and the
  matching `--keep-original-sound` flag to both CLI commands.

  The server flipped both endpoints' defaults: a request that does **not** set
  `keepOriginalSound` now returns the generated audio alone, where it previously
  returned the source video's speech with the generated music ducked underneath.
  `videoToVideoSound`'s default result therefore carries no `music_processed`
  stem, since with no voice source there is no processed track. That change is
  server-side and applies whether or not you upgrade — this release is what lets
  you opt back in.

  The two knobs are independent: `keepOriginalSound` picks the **voice source**
  (whole original track, or `preserveSpeech` for the isolated speech only) and
  `ducking` picks how it is **combined** with the generated audio (dynamic duck,
  or `ducking: false` for a static voice-forward mix). `keepOriginalSound`
  supersedes `preserveSpeech`; no combination is rejected.

  `keepOriginalSound` is video-only. `VideoToSoundParams` types it `never`, so
  passing it to `videoToSound` is a compile error rather than a field the server
  silently drops — the mirror of how `outputFormat` is kept off
  `videoToVideoSound`. The CLI rejects `--keep-original-sound` on `video-to-sound`
  for the same reason.

  `video-to-video-music` also gains `--no-ducking`, which the SDK already
  supported but the CLI never exposed. Without it the static-mix combination was
  unreachable from the command line.

## 0.10.0

### Minor Changes

- 447bc10: Add `mp3` as an output container, expose `outputFormat` on `videoToSound`, and add `ducking` + `segments` to `videoToVideoMusic`.

  - `TextToMusicParams.outputFormat` and `VideoToMusicParams.outputFormat` now accept `"mp3"` (320 kbps) alongside `"m4a"` and `"wav"`. The async gate widened with them: any container other than the `m4a` default is a finalize-time transcode and requires `mode: "async"`, where the check previously named `"wav"` specifically. CLI `--format` accepts `mp3` on `text-to-music` and `video-to-music`, and anything but `m4a` now implies `--async`.
  - `videoToSound` gains `outputFormat` (`"wav"` default, or `"m4a"`/`"mp3"`), applying to the combined music + SFX track only — the `music` and `sfx` stems keep their native formats. `videoToVideoSound` does **not** take it: it always muxes the mix into an mp4. To make that a compile error rather than a value the server ignores, the params type split into `VideoToVideoSoundParams` (the base, now used by `videoToVideoSound`) and `VideoToSoundParams extends VideoToVideoSoundParams` (adds `outputFormat`). `VideoToVideoSoundParams` is newly exported. Passing `outputFormat` to `videoToVideoSound` no longer type-checks; every other usage is unchanged.
  - `videoToVideoMusic` gains `ducking` and `segments`. `ducking` is default-ON server-side, so it is omitted from the request when unset — pass `false` for music-only audio. `segments` takes the same `Segment[]` shape as `videoToMusic`.

  The `videoToVideoMusic` endpoint also changed behavior server-side: the returned video's audio now carries the source's speech with the generated music ducked under it, where it was previously music-only. Pass `ducking: false` to restore the old sound. Its input is now restricted to H.264, H.265/HEVC, VP9 or AV1 video (mp4/mov/m4v/webm) at up to 360 seconds, since the source picture is copied without re-encoding. Both are documented on the params type.

## 0.9.0

### Minor Changes

- 99ba0b6: Add the optional `ducking` boolean to dubbing (`DubbingParams.ducking`, CLI `--ducking`). Default off server-side: the background music/effects bed is always kept, at a constant level; pass `true` to duck it under the dubbed voice. Free parameter.

## 0.8.0

### Minor Changes

- 926195e: Add `variantsNum` (1-10, default 1) to generate several distinct music
  variants in one request: `textToMusic`, `videoToMusic`, `videoToVideoMusic`,
  `videoToSound` and `videoToVideoSound`. Cost scales linearly, and values
  above 1 are never covered by the free trial. On `textToMusic`/`videoToMusic`
  it requires `mode: "async"`, same as `outputFormat: "wav"` and
  `preserveSpeech`.

  Result envelopes gain per-variant data, strictly additive: `MusicMediaEntry`
  carries an optional `title`; `VideoResult` gains `videos[]` (`video` stays a
  permanent alias for `videos[0]`); `SoundResult` gains `outputs[]` (the
  existing top-level fields stay permanent aliases for `outputs[0]`); task
  results (`tasks.get`/`tasks.wait`) echo `variants_num` when it was above 1.
  These arrays are present even at the default `variantsNum` of 1, as a
  single-entry array.

  The CLI gains `--variants <n>` on the five affected commands. At the default
  of 1, every command still writes exactly one file; above 1, one file is
  written per variant, with the variant's index inserted before the extension
  (e.g. `--output track.wav --variants 3` writes `track.0.wav`, `track.1.wav`,
  `track.2.wav`).

## 0.7.0

### Minor Changes

- 3d19e10: Add dubbing support. `client.dubbing.submit()` / `.generate()` call `POST /v1/dubbing`, dubbing one video into several target languages in a single async call. The result's `outputs` field maps each language code to a dubbed `.mp4` URL. The CLI gains a `sonilo dubbing` command that writes one file per language, and waits up to 1 hour by default (override with `--timeout <ms>`) instead of the SDK's generic 10-minute default, since the dubbing backend itself keeps trying for up to 2 hours.
- c0c559d: Make the free trial visible before it runs out, and distinguishable when it does.

  `TrialExhaustedError` is a new subclass of `PaymentRequiredError`, raised for
  the `402` whose body carries `code: "trial_exhausted"` — the free trial for
  that service is spent and the account has never been funded, so a retry can
  never succeed and the caller should ask for a payment method instead. Existing
  `catch (err) { if (err instanceof PaymentRequiredError) ... }` code keeps
  catching it unchanged; order the checks most-specific-first to tell it apart
  from a funded wallet that ran dry (`insufficient_balance`).

  `sonilo account` now prints a one-line free-trial summary
  (`Free trial: text-to-music 1/2 left, ...`) on stderr, leaving stdout as pure
  JSON so pipelines are unaffected. The line is omitted for accounts that have
  no trial allowance to report.

## 0.6.0

### Minor Changes

- d64b524: Add the `trial` field to `AccountServices`, mirroring the API's free-trial
  quota on `GET /v1/account/services`.

  Integrations previously had no way to see a free trial running out: the only
  signal was a `402` on the next generation call, so a newly signed-up developer
  hit a hard failure instead of a prompt to add a payment method. `trial` now
  reports `granted` / `used` / `remaining` per service, so callers can degrade
  gracefully before the trial is spent.

  The field is optional: the API returns it only for self-serve accounts and
  omits the key entirely otherwise, so consumers must treat it as possibly
  absent. The new `TrialQuota` type is exported from the package entrypoint.

## 0.5.1

### Patch Changes

- 38cdfa2: Let wrappers identify themselves in `X-Sonilo-Client`

  The CLI and video kit build on the SDK, so every call they made reported as
  `sdk-js` — making their traffic indistinguishable from direct SDK use in
  server-side analytics, with no way to recover the split retroactively.

  `SoniloClientOptions` now takes optional `clientName`/`clientVersion`,
  defaulting to `sdk-js` and the SDK version. The CLI sends `cli-js` and the
  video kit sends `videokit-js`. A caller-supplied client keeps its owner's
  identity; only the kit's internally constructed default clients are tagged.

  Also fixes two version bugs found along the way: `version.ts` had drifted to
  `0.4.0` while the package was `0.5.0`, so every request under-reported the SDK
  version; and `sonilo --version` printed the SDK's version rather than the
  CLI's. Both constants are now generated from `package.json` by
  `scripts/sync-versions.mjs`, chained onto the `version` script so changesets
  cannot bump one without the other.

## 0.5.0

### Minor Changes

- 2be192e: Add `videoToSound` and `videoToVideoSound` for the combined music + sound-effects
  endpoints, with the `SoundResult` type carrying the mixed `output_url` and the
  `music` / `music_processed` / `sfx` stems. `download()` now also accepts a bare
  URL string.

## 0.4.0

### Minor Changes

- 23b67f1: Add `videoToVideoMusic` and `videoToVideoSfx` resources (async video-output endpoints). Add `preserveSpeech`, `outputFormat`, and `ducking` to `videoToMusic.submit`, `mode`/`outputFormat` + async `submit()` to `textToMusic`, and a `ducked` field on music results. Fix the client version header (was 0.2.0).
