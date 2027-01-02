# AcademiX Backend Prototype

## Unit Mastery Path

The authenticated `GET` and `POST /chat/mastery-path/:lessonId` endpoints use
the selected student's Unit and have no impact on the existing tutor history.
POST accepts `start` or `answer`; answers include the current path version and
typed text and/or a single work photo. Photos are used for that check only and
are not persisted in Mastery Path. Apply
[`20261221_unit_mastery_paths.sql`](db/migrations/20261221_unit_mastery_paths.sql)
before deploying clients. The migration adds a service-role-only progress table
and an idempotent Orchard credit function; it does not change existing tables or
policies. Mastery is an in-app badge, not a school grade.

Apply [`20261222_unit_mastery_templates.sql`](db/migrations/20261222_unit_mastery_templates.sql)
for reusable Unit teaching material. Curriculum publication and school syllabus
provisioning prepare it in the background. Existing Units without a template
prepare it on first use; later students reuse the same material for that
revision. Lesson plans contain no student data. Each student's progress is
private and stays on the version they started; written feedback is still
generated per attempt.

Web and updated mobile clients opt in with `pathVersion=3`. For a new path,
the backend maps the indexed Unit in sections before preparing one short
session per mapped concept. Each session requires passing independent
retrieval, application and reasoning checks. A wrong answer can insert one
guided practice item for that concept; passing it returns to the original
check rather than replacing it. The two mixed checks unlock three new
retention checks after 24 hours. The badge and Orchard credit are awarded only
after the retention checks are passed. Legacy paths with progress keep their
original completion rules.

Adaptive templates use a revision key and the existing JSON columns; no
additional migration is required. Curriculum publishing and school provisioning
prepare shared templates ahead of time. After student sign-in, the existing
quiet two-worker page preload queue prioritizes discovering accessible curriculum Units and sends
`POST /chat/mastery-path/:lessonId?pathVersion=3` with `{"action":"prepare"}` to
warm missing shared templates without opening or updating student progress.
No Unit selection is needed. Exam restrictions, account changes and portal
teardown stop further preparation requests; selecting a Unit remains a fallback.
Web preparation resumes when a hidden tab becomes visible. Shared generation
runs at most two Units at a time per backend process; an opened Unit moves
ahead of queued background work without duplicating an existing job.
Opening Mastery Path resumes the saved path or starts one automatically. For a
cold template, start can return `preparing: true` and a null `path`; the clients
retry while preparation finishes, backing off from three-second to ten-second
polling rather than reporting a generation failure after three minutes.
Closing the panel cancels polling; actual request failures still show a retry.
First-time generation is not instant, especially for large Units or a cold
curriculum; only completed templates are cached and reused.
Installed legacy clients can keep using legacy
paths but need an update (or the website) for an adaptive path.
While a student has Mastery Path open, both clients show an explicit preparation
card with an indeterminate indicator until the first lesson is ready. A failed
request replaces that status with a visible error and retry control.

The circle-angle pilot adds an optional `step.circleAngle` example to Maths
teaching steps whose existing text explicitly describes the centre and
circumference angles on the same arc as a double/half relationship. This
conservative English-text match can miss other valid wordings. The fixed 100°
example is generated on read, without changing saved plans or progress; it is
not a reconstruction of a PDF question. The backend omits it if any homework
is locked or homework status cannot be verified. No migration is required.

Numeric checks, including final challenges, require a finite JSON-number
answer plus a hint and explanation; written checks require a marking rubric.
Incomplete generated plans are not saved. One corrective retry includes the
specific validation error and the rejected plan, without regenerating valid
cached templates or changing students' saved progress.
Every adaptive generation stage explicitly requests a JSON object in its prompt,
as required by OpenAI's JSON response mode. Each concept session is generated
in its own request (up to three at a time); validation errors name the exact
field so up to two corrective retries can fix it, and a session that repeats
an earlier question is rebuilt with those questions to avoid.
If concept organization omits mapped objectives, the server logs the omission
and retains those original, source-linked sessions. No skill is dropped and
the whole Unit no longer fails solely because the organizer skipped an ID.

Language Units use strict OpenAI response schemas for concept practice,
mixed checks, next-day review and legacy bite-size plans. Teaching and
questions stay in the subject language; field names and grading types stay
in English. Quick checks have three options, while written interpretation
uses a rubric. The backend still validates sources, answer keys and question
counts before saving a shared template.
Other subjects also use strict response schemas for sessions, assessments and
legacy bite-size plans. They allow only complete choice, numeric or written
grading shapes, including formula/explore visuals where useful, so unsupported
question types cannot repeatedly block a Unit. Semantic validation and bounded
corrective retries still run before caching; valid existing templates are reused.

Mastery Path names the Unit's language explicitly at each generation stage.
It checks generated prose against the expected writing system, including
topic titles, visual labels, options and review checks. A mismatch triggers
the same bounded corrective retry as a malformed check. Script validation
does not distinguish languages sharing a script. Source filenames are metadata,
not lesson prose. Valid older templates are reused; a mixed-script template
is replaced under a separate revision. Only untouched student paths adopt
that correction, with the usual homework review and version checks.

Language and theory subjects (social science, history, geography, civics,
political science, economics, sociology, psychology, philosophy and business
studies) use textbook-based checks only. Their "application" step asks
students to understand the Unit content (meaning in context, cause and effect,
comparison or significance) rather than an invented real-life scenario; finals
and next-day review follow the same rule. Mathematics and the sciences keep
the textbook-plus-scenario balance. Older scenario templates for these
subjects are not reused: they are prepared once under a separate revision,
and only untouched student paths adopt them. Paths with answers keep their plan.

### Question banks in Mastery Path

An academic owner can attach an optional question-bank PDF to a subject and
class, for a syllabus or a single school, from `/owner` → **Curriculum Upload**
(offered right after a textbook is published, and listed per subject).
Subjects without a bank behave exactly as before. Apply
[`20261223_question_banks.sql`](db/migrations/20261223_question_banks.sql)
and [`20261225_question_bank_unit_scope.sql`](db/migrations/20261225_question_bank_unit_scope.sql)
before use; they add service-role-only tables with RLS enabled and change no
existing table or policy. The first migration is required for all question
banks. The second adds Unit-specific scope; whole-subject banks continue to
work without it, while Unit-targeted uploads report that the database update is
needed.
`apply-rls.yml` applies every file in `db/migrations/`.

Owner routes sit under the existing `/auth/owner/curriculum` prefix and owner
MFA, so no CloudFront change is needed:

- `GET /auth/owner/curriculum` also returns `questionBanks` for the selected
  syllabus or school.
- `POST /auth/owner/curriculum/question-bank?syllabus|schoolId&subject&className&fileName[&unitId]`
  takes a binary `application/pdf` body (up to 100 MB) and streams NDJSON
  progress, like the textbook upload. Questions, marks, pages and any printed
  answers are extracted from the PDF (up to 2,000 questions per bank). Each
  upload is a separate bank; a subject and class can hold several, and removing
  a bank deletes only that file's questions. Omit `unitId` for a whole-subject
  bank; provide a Unit id to limit it to that one Unit. Unit-targeted uploads
  are validated against the selected owner library, class and subject. Scanned
  pages in question-bank PDFs are transcribed with the configured vision model
  in the original language; mixed scanned and text pages retain their source
  page numbers. Processing may take longer and make a model request per scanned
  page. Unreadable pages fail the upload. Transcriptions, mathematical notation
  and diagram descriptions can contain mistakes and should be reviewed; original
  diagrams are not displayed to students. The extraction prompt asks the model
  to omit scan-derived questions whose essential information is illegible or
  appears only in an image, but this is not guaranteed.
- `POST /auth/owner/curriculum/question-bank-preview` takes the same binary PDF
  upload and library/class/subject query parameters. For one selected subject,
  it proposes whole-page sections matched to existing Units in that library.
  `POST /auth/owner/curriculum/question-bank-publish` takes `{ previewId,
  confirmed: true }` and saves a separate PDF and Unit-scoped bank per match.
  The owner reviews the source ranges and excluded pages before publishing.
  Scanned PDFs are supported. If sections share a page or cannot be matched
  safely, upload the individual Unit banks instead. This does not create Units
  or replace existing banks.
- `POST /auth/owner/curriculum/question-bank-text` accepts JSON with
  `{ syllabus|schoolId, subject, className, unitId?, text }` for a pasted
  question bank (up to 100 KB). `unitId` has the same scope as the PDF endpoint.
- `POST /auth/owner/curriculum/delete-question-bank` with `{ bankId, ... }`
  removes a bank and everything generated from it.
- `GET /auth/owner/curriculum` with `schoolId` also lists the non-failed banks
  the school inherits from its syllabus library (`source: "shared"`, read-only
  there); every bank reports `hasFile`.
- `GET /auth/owner/curriculum/question-banks/:bankId/file?syllabus|schoolId`
  returns the stored bank PDF inline. A school may open its own banks and its
  syllabus library's banks only.

Question-bank material is generated per Unit and bank, after the Unit's shared
Mastery Path template exists, then cached insert-only; in-progress student
paths are never reset. The model assigns the bank's questions to each concept
and, for each question, writes plain-language steps, a memory hook, an
exam-ready answer and keywords. A whole-subject bank drops questions the Unit
does not teach; a bank linked to this Unit keeps every question, under the
closest concept. When the PDF printed no answer, the model works one out from
the Unit text (with reasoning). For a question whose values appear only in an
unseen figure, the answer is the exam method and which values to read from the
figure; only unclear questions are marked not answerable. Changing these rules
bumps the overlay revision, so every Unit is prepared again once. Generation
runs at most two jobs per process, never blocks a request, and a failed job
waits 60 seconds before it is retried. Language subjects are checked for the
Unit's language, and a wrong-language result is discarded.

### Owner response timing

With `PERFORMANCE_LOGGING=true`, guarded owner responses expose `owner_auth`
separately from handler timings in `Server-Timing`. Timing does not change
session validation or MFA.

Adaptive clients (`pathVersion=3`) receive `path.questionBank` only on a concept
teaching step that has questions:

```json
{ "status": "ready | preparing | withheld", "concept": "…", "message": "…",
  "items": [{ "id": "…", "question": "…", "marks": 3, "steps": ["…"],
              "answer": "…", "remember": "…", "keywords": ["…"] }] }
```

`preparing` carries no items; clients re-read the same `GET` with a short
backoff and merge the result only while the path version and session key still
match. `withheld` appears while the student has locked homework in the subject:
the questions are reviewed with the homework-answer guard and fail closed, so
they cannot reveal an assigned answer. At most 10 questions show per concept.

**Teach me as a story:** `POST /chat/mastery-path/:lessonId?pathVersion=3` with
`{ "action": "story", "itemId": "…" }` returns
`{ "success": true, "story": { "itemId", "title", "paragraphs": [], "takeaway" } }`.
It only serves questions from concepts the student has already reached
(404 otherwise), rejects malformed ids (400), and returns 503 with the withheld
message when homework protection applies. Stories are cached per question.

Question-bank study is optional and ungraded. It never changes mastery
progress, retention checks, the Unit badge or Orchard credit. Owners should
spot-check model-written answers for questions the PDF did not answer. A
whole-subject bank can appear under more than one matching Unit. Unit-scoped
banks are stored separately and only appear in their linked Unit.

## Owner curriculum library

In `/owner` → **Curriculum Upload**, publish a single PDF, plain text, or a
multi-unit PDF to a syllabus. Matching schools inherit the units automatically
by class, including before teacher assignment. **Registered schools** →
**Subjects & curriculum** adds school-only units and hides or restores shared
units without changing other schools. The school website retains a read-only
curriculum view. Existing teacher-owned content is not migrated or replaced.
Sam, the curriculum and Orchard read inherited units live, so no copying is
needed. Flashcards and Quiz Rush are generated on upload. Any missing decks are
retried in the background when a school registers or its syllabus changes, and
existing decks are skipped. If the shared library cannot be read, student and
teacher features fall back to school-uploaded content only.

Before deploying, verify that the existing syllabus and advisor-hardening
migrations are present, then apply
[`20261217_owner_curriculum.sql`](db/migrations/20261217_owner_curriculum.sql).
No existing RLS policies are changed. Owner routes use the existing `/auth`
prefix and owner MFA. Managed documents are stored once in
`local-data/owner-curriculum` on the backend, not in Supabase Storage or S3.
Keep this directory private and include it in disk capacity and backup plans.
Downloads go through authenticated endpoints. Multi-unit previews expire after
15 minutes and must be published from the same owner account and backend process.
Each subject can also hold an optional question-bank PDF that feeds the student
Mastery Path; see [Question banks in Mastery Path](#question-banks-in-mastery-path).

## Visual Learning videos

Owners generate one narrated, animated video per Unit from **Owner portal → Visual Learning**. It is reused by every school on that syllabus, or by that school for a school-only Unit.

- Migration: `db/migrations/20261230_visual_learning.sql` (`unit_visual_lessons`, `student_visual_lesson_progress`; service role only).
- Generation (`POST /auth/owner/visual-learning/generate`) processes all readable `lesson_chunks` for the selected Unit in document/page order, including indexed PDF figure descriptions. Section sizes bound individual model requests, not total text or number of scenes. The script explains why each concept, step and method holds, rather than reading the textbook out: the textbook decides what is taught, the model adds the reasoning, and the review flags unexplained statements. Teaching scenes must cite the supplied excerpts; skips for repeated/non-teaching material need a reason. Each section is reviewed and revised if needed. The Unit has one hook, a worked example, a quiz, a summary, real-world applications and a "why it matters" ending.
- Incomplete AI responses that reach the per-request output limit trigger smaller section retries; partial content is never saved as a completed video. Empty provider responses are retried up to three times, while refusals are reported without retrying.
- Storyboard and review requests have separate response budgets. A truncated review is retried without rebuilding its valid draft; a short section that still exceeds its budget gets one retry (with a larger budget for the default model). Other model overrides retain the previous 16,000-token ceiling. If those bounded retries fail, the version fails explicitly rather than publishing incomplete content. The owner progress label distinguishes preparation, review and revision.
- Concept, derivation and example scenes require validated drawing instructions, not arbitrary SVG or code. The backend expands these into `diagram` marks on a 400 × 300 board, timed from ElevenLabs `with-timestamps` item cues. It computes the geometry for circle fractions, central and inscribed angles and axes. The same vocabulary covers labelled figures, vectors, motion and process diagrams across subjects. These are generated teaching illustrations, not the original PDF images. Review their accuracy against the textbook before approving.
- Earlier versions retain their original content. Choose **Generate new version** to illustrate and expand an existing Unit. Generation runs in the backend process and updates its timestamp while active; a restart interrupts it. Longer Units can take significantly longer and consume more model and ElevenLabs credits.
- Diagram parts are highlighted while the narration names them. `visual-highlight.ts` matches label text to the timed narration words ("√2 cm" and "square root of 2 centimetres") when a video is read, and also lights the side, angle or lettered points referred to. It needs no regeneration. Parts the narration does not name are not highlighted.
- Owner generation shows the current textbook section or narration scene, and `POST /auth/owner/visual-learning/versions/:id/stop` stops further work; credits already consumed cannot be recovered. If a different server receives the stop, the worker detects it on its next progress update or heartbeat (normally within 10 seconds). An interrupted or stopped job does not produce a reviewable video.
- A generation that hits an error retries itself from the saved progress, waiting 5 seconds and doubling to at most 2 minutes. It fails after 10 attempts in a row with no new section or scene, or immediately when retrying cannot help (missing material, rejected ElevenLabs key or request, exhausted credits). **Stop generation** also cancels a waiting retry. A server restart is not retried.
- A failed, stopped or interrupted job keeps `checkpoint.json` (drafts, review results, completed sections and narrated scenes) and its MP3s in `local-data/visual-learning/<videoId>/`. `POST /auth/owner/visual-learning/versions/:id/resume` continues the same version from there; only the request in flight at the failure is repeated. Resume is refused if the Unit material changed. After an unexpected restart the row reads as generating for up to 30 minutes; **Stop generation** makes it resumable immediately. Versions that failed before checkpoints existed cannot be resumed. The checkpoint is removed once the video reaches review, and rejecting a version deletes its saved files.
- New narrations are measured with `ffprobe`. A video of up to 35 minutes stays whole; a longer one is divided into evenly sized parts of roughly half an hour, cutting where a new concept or textbook section starts unless that would leave the parts badly uneven. No scenes are discarded; an individually hour-long scene fails. Owner review covers all parts. Updated clients request `?multipart=1` and save global scene progress; older clients receive the whole video, or only part one with an update notice when it runs an hour or longer. Parts are stored with the video, so changing this rule does not regroup existing videos by itself.
- Narration MP3s are stored under `local-data/visual-learning/<videoId>/` and served only through short-lived signed `/chat/visual-lessons/media/...` URLs for approved or in-review versions.
- New versions start in `review`. Students see a video only after the owner approves it, and approving retires the previous version.
- Student routes are under `/chat/visual-lessons`, so the strict-exam restriction on `/chat` also applies to them.
- `POST /auth/owner/visual-learning/versions/:id/delete` permanently removes a version, its saved audio and students' progress on it. A running generation must be stopped first.
- Home Sam is also on the Visual Learning page. "Ask Sam" pauses the video and sends `video: { lessonId, scene, timeMs }` to `/chat/quick` or `/chat/quick-stream`. The server checks the student's access to that Unit and reads the approved storyboard (narration, on-screen text and diagram labels around the paused scene); clients never send video text. Locked-homework rules still apply.
- `GET /chat/visual-lessons/:lessonId/questions` mirrors the Mastery Path question bank onto the video: `{ groups: [{ scene, concept, items }], preparing, message? }`. Each concept's saved `unit_question_bank_plans` questions are placed on the teaching scene that best matches it (word overlap within the concept's in-order share of scenes, `visual-learning/visual-questions.ts`); no model writes or re-words questions. `scene` counts from the start of the whole video. A Unit with no question bank returns no groups. If the current concepts have no saved assignment yet, the shared Mastery Path job is started and `preparing` is true. Locked-homework rules withhold every question with `message`.
- Requires `ELEVENLABS_API_KEY` regardless of `SAM_TTS_PROVIDER`. Optional overrides: `VISUAL_LEARNING_VOICE_ID`, `VISUAL_LEARNING_MODEL_ID`.

## Legacy curriculum PDF uploads

Legacy clients send PDFs as binary `application/pdf` bodies (maximum
100 MiB per file) to `/curriculum/pdf-import/preview-file` and
`/curriculum/lessons/:lessonId/documents/upload-file`. Existing JSON endpoints
remain compatible; their existing 25 MiB JSON-body limit is unchanged. Large
files must use the binary endpoints. Authentication and school ownership are
checked before accepting a file. One heavy PDF operation runs at a time per
backend process. Temporary source files and disk-backed previews are private,
not served from `/uploads`; previews expire after 15 minutes.

Binary upload operations and `/curriculum/pdf-import/publish-stream` return
NDJSON with blank heartbeat lines and a final `done` result or `error` frame.
Keep reading until the terminal frame. An interrupted connection does not
prove that publication failed: refresh curriculum/document status before
retrying. No global proxy or JSON limit increase is required.

New PDFs are parsed with PDF.js, preserving physical page numbers including
blank pages. Meaningful raster/vector visual pages are rendered one at a time
at a maximum 1600-pixel side using `@napi-rs/canvas`; the configured vision-capable
LLM describes diagrams, labels and charts. These AI-interpreted descriptions
are labelled and indexed into existing page/document/unit-scoped
`lesson_chunks`, not displayed as images. Existing PDFs are not reprocessed.
There are no schema/RLS changes or separate public image assets. Diagram
processing uses additional AI calls and may take several minutes; missing
vision/rendering support fails indexing explicitly rather than claiming success.
Pages with many transparency masks render in a short-lived, tiled subprocess
at the same output resolution. Tiles are flattened before composition so native
mask buffers cannot accumulate in the API process. Worker errors stop publication.
Descriptions can be imperfect: Sam must disclose unclear source details, not
invent them. Existing locked-homework review and unit boundaries still apply.

Searchable PDFs of at most 400 pages are supported. Text reconstruction removes
overprinted heading shadows and joins small-cap fragments. Where a contents
list exists, its titles must match unique actual unit openings, including
decorative numerals and wrapped titles; printed-to-physical page offsets must
agree throughout. Repeated running headers and large exercise numbers alone
are not contents-backed unit boundaries. Missing, repeated, inconsistent or
shared-page boundaries remain rejected.

Illustrated unit dividers can place their titles near the bottom or middle.
They require an exact numbered contents/title match, a matching printed footer,
consistent page offsets and no extracted teaching prose on the divider. Their
images are also reviewed before splitting. Closely aligned contents rows can
separate a unit's number/page reference from its title.

English grouped-unit and Social Science contents ranges are matched to unique
large-title opener pages, not their inner stories, poems or exercises.
Every header-review batch also receives the contents hierarchy, so a separately
titled story or poem within a listed unit is not mistaken for a missing unit.
Hindi and Malayalam books use a separate native-script path: numbered contents
and numbered opener layouts must agree; Malayalam printed pages and independently
OCR-read contents/opener titles must also agree. Hindi contents may list only
inner pieces, so its unit count is checked against sequential `इकाई` openers.
Native-language text is OCR-read before indexing instead of indexing damaged
font mappings. Original PDF pages and split verification stay unchanged.
The runtime needs Tesseract with `hin` and `mal` language data (included in the
Docker image); local development needs the same executable and language data.
OCR renders the text layer without decorative artwork, one page at a time.
Missing OCR support, unreadable titles or conflicting boundaries fail explicitly.
OCR is not perfect; review the native-language titles in the preview.

Scanned/image-only teaching pages still require OCR before multi-unit import.
An English scanned suffix that cannot be confirmed as unrelated back matter
may instead be retained when local OCR recovers substantial readable text;
the original PDF and the OCR text both remain in the final unit.
Scanned pages at the very end may be excluded only after individual visual
confirmation that they are unrelated publisher/civic back matter, not teaching
content, exercises or answer keys. Uncertain pages block the import. Excluded
pages remain listed in the preview for school review. PDF.js uses its bundled
WASM decoders, including JBIG2, in both parsing and visual rendering. Split PDFs
are verified against every source page before image indexing, so excluded pages
and other units cannot supply diagram descriptions.
Multi-unit publication embeds chunks in batches of at most four requests while
preserving their source order. The server still processes one large PDF at a
time; another request receives a busy response until processing finishes.

## Student class leaderboard

`GET /progress/report-cards` includes a leaderboard for the authenticated
student's school and class. It uses the newest exam (by creation time) with all
class subjects entered for every roster student. Equal totals share competition
ranks. If a newer exam is incomplete, `leaderboardPending` is true and the last
complete exam remains visible. Entries contain only name, rank and an own-entry
flag; only the requesting student's percentage is returned. Marks are paginated
before ranking. No schema or RLS changes are required.

## OpenAI model migration

The backend defaults to `gpt-6-luna` for chat and `gpt-transcribe` for
recorded voice input. `OPENAI_CHAT_MODEL` and `OPENAI_STT_MODEL` still override
those defaults. Luna requests use `reasoning_effort: none` and
`max_completion_tokens`; other configured chat models retain their existing
request parameters. Before deploying, evaluate representative synthetic tutor,
homework-safety, grading, image and transcription cases for quality, latency
and cost. Check deployment overrides separately; changing defaults does not
change an existing override or deploy the backend.

Sam's audio output still defaults to `gpt-4o-mini-tts`, which OpenAI plans to
shut down on January 6, 2027.

### ElevenLabs voice

Set `SAM_TTS_PROVIDER=elevenlabs` and `ELEVENLABS_API_KEY` to speak Sam's
approved text with ElevenLabs (`eleven_v4_turbo`, voice "Jade - Upbeat and
Natural" by default). `ELEVENLABS_VOICE_ID`, `ELEVENLABS_MODEL_ID` and
`ELEVENLABS_BASE_URL` (for example a data-residency endpoint) are optional
overrides. A voice chosen from the Voice Library may need to be added to the
account's voices before the API can use it.

ElevenLabs reads the supplied text rather than generating a reply, so no
transcript check is applied. Square brackets are sent as parentheses because
Eleven v4 treats bracketed text as delivery or sound cues, and emoji are
removed. Speed is limited to ElevenLabs' 0.7–1.2 range. MP3 streams
progressively; WAV requests use 24 kHz PCM wrapped as WAV. Sanskrit, Maithili,
Manipuri and Santali are not listed for Eleven v4, so they keep using the
OpenAI voice, as do requests that explicitly ask for a non-Sam OpenAI voice
(such as the mobile teacher assistant's `ash`). Rate-limit and server errors are retried once; if ElevenLabs is
still unavailable or misconfigured, that clip uses the OpenAI voice and the
fallback is logged. Students' approved replies are sent to ElevenLabs for
synthesis, so review the processor and privacy terms before enabling it.

### Realtime voice experiment

Setting `SAM_REALTIME_TTS_EXPERIMENT=true` selects `gpt-realtime-2.1-mini`
for the OpenAI voice using the Realtime API; it does not use
`OPENAI_TTS_MODEL`. The adapter buffers each
response, requires the model transcript and a separate audio transcription to
match the approved script, and withholds audio on mismatch or failure. These
checks do not guarantee what is audible. Short clips containing names can be
rejected when the transcription mishears the name, which shows students
"Sam's voice is unavailable".

The experiment returns compatible WAV or MP3, but playback starts only after
the whole segment is generated and checked. MP3 encoding requires `ffmpeg` with
`libmp3lame` (included in the backend Docker runtime; install separately for
local evaluation). Realtime supports speeds from 0.25 to 1.5; other requested
speeds fail explicitly. Voice generation and the separate transcription incur
additional charges, including for discarded prefetched audio. Strict matching
can also reject valid speech due to transcription, punctuation, numeric or
regional-language differences. Evaluate synthetic English and regional-language
samples, locked homework, interruptions, web/Android/iOS playback, lip-sync,
latency and cost before considering a rollout. Keep the existing voice until a
replacement passes that evaluation; setting `OPENAI_TTS_MODEL` to the Realtime
model cannot work with the old speech endpoint.

## Opt-in latency diagnostics

Set `PERFORMANCE_LOGGING=true` on the backend and restart it to enable one
`request_performance` JSON log per HTTP controller request. It is off by default.
Logs contain a generated trace ID, controller/action, outcome, handler duration,
stage durations/call counts, and returned OpenAI chat token usage (including
cached input tokens where supplied). No questions, replies, recordings, images,
user IDs, URLs, query parameters or credentials are added to these logs.
Existing application/activity logging is unchanged.

Tutor stages cover history/curriculum/homework reads, input embedding, chat
preparation, model calls, homework-safety checks, regional speech preparation
and verification, audio generation/download, and transcription. Stage durations
are inclusive and may overlap: do not sum them as total request time.
Failed/cancelled requests include unfinished stage time up to completion.
Background work after the handler returns is excluded.

`Server-Timing` and `X-Performance-Id` response headers are emitted only when
enabled. Browser DevTools can inspect them; mobile diagnostics can correlate
them with the client request. Handler timing starts after authentication guards;
it excludes network, body upload/parsing and most response serialization/transfer.
Token usage is not a billing estimate and does not account for audio, embeddings,
missing usage or provider retries without returned usage.

Use a short observation window with normal, authorized school interactions.
Compare median/p95 timings, error/cancellation counts and token use across text,
photo, English voice and regional voice scenarios before changing models or
compute. Disable diagnostics afterward to avoid unnecessary log volume.
This instrumentation adds no AI calls and changes no models or service tiers.
Run `TS_NODE_TRANSPILE_ONLY=1 node --test -r ts-node/register src/shared/request-performance.test.ts src/chat/chat.performance.test.ts`.

## Student Unit Tutor streaming

Unit retrieval combines semantic similarity with bounded lexical matching for
minor word typos, retaining the existing document coverage and selected-unit
filters. Unit Sam interprets informal wording and short contextual replies before
rejecting scope; ambiguous requests get a clarification rather than a guessed
answer. This does not expand the source boundary or unlock homework. Home Sam's
retrieval and prompts are unchanged.

Home and Unit Sam match locked homework using substantive question words, not
generic wording such as "what is" or incomplete instructions. A topic embedded
inside a longer assignment does not by itself identify that assignment.
Title-only redirects require an explicit homework/assignment/worksheet reference.
Questions naming the selected Unit stay in that Unit rather than being redirected
because another subject's assignment repeats the same question.
Old homework routing notices remain visible in chat but are excluded from teaching
and review context. All locked assignments still undergo answer-leak review before
text or audio is released; specific homework matches remain concept-only.

`POST /chat/stream` accepts the same authenticated payload as `POST /chat`,
which keeps its existing JSON response for older clients and teacher flows.
The streaming response is `application/x-ndjson`: each line is a JSON object
with `type: "delta"` and `text`, `type: "done"` and the original successful
`result` envelope, or `type: "error"` and `error`. Blank heartbeat lines every
ten seconds keep idle connections alive. A closed connection aborts model
generation; backpressure is respected. EOF without `done` is an error, never a
completed answer.

Only student Unit replies with no locked homework stream live. If any assignment
requires the existing homework review, the draft and any rewrites remain hidden;
only the approved final result is sent. This conservative gate also applies to
apparently unrelated questions while locked homework exists. There are no new
classification/model calls, and prompts, models, token limits and safety rules
are unchanged. OpenAI streams tokens; existing Ollama/mock fallback paths remain
buffered. Teacher UI calls are unchanged; web Home Sam uses its separate stream below.

Web/mobile keep partial text separate from conversation history, remove it on
Stop/error/context changes, and use the final result for followups and voice.
Voice still starts only after completion/approval; this is not audio streaming.
Website Unit Sam additionally opts into `prepareVoice: true` for student voice
requests. These requests receive an approved `reply` frame before the audio-bearing
`done`, using the same approval-gated opening prefetch described below at the
normal synthesis speed (1). Unit clients apply the selected 0.6–1.8x playback
rate once, including to preloaded openings and later segments. Only drafts longer than 160 plain characters prefetch
an opening, preserving one whole TTS request for short replies. The website reuses
matching audio and allows 512 KiB frames for this opt-in only. Ordinary Unit/mobile
streams and teacher callers retain the original delta/done/error protocol.
Deploy the backend before updated clients. The existing CloudFront `chat*`
behavior and tutor/exam guard already cover this subpath; no new prefix is needed.
Streaming headers are sent before generation, so final `Server-Timing` headers
are unavailable; opt-in backend timing logs still cover the complete handler,
and mobile request timing ends after stream decoding.

Run `TS_NODE_TRANSPILE_ONLY=1 node --test -r ts-node/register src/llm/openai-stream.test.ts src/chat/chat.performance.test.ts`.

### Home Quick Sam streaming and English audio startup

Web Home Sam opts into authenticated `POST /chat/quick-stream`; `/chat/quick`
remains compatible with mobile and non-streaming callers. It accepts the same
message/history/homework fields plus `prepareVoice: true` when voice is enabled.
Its NDJSON deltas follow the same conservative homework gate as Unit Sam; any
locked assignment keeps draft text hidden. The out-of-scope sentinel is withheld.
An additional `reply` frame carries the fully approved result and `voicePending`
flag, so final text does not wait for audio. The `done` result can include
`voiceStart: { text, audioBase64, mimeType, ... }` or an explicit voice error.
Web limits audio-bearing frames to 512 KiB; ordinary Unit text frames retain 64 KiB.

For eligible plain English openings, one short TTS segment is prepared during
model generation and homework review. This draft audio never leaves the server
until its text matches the complete approved reply's opening; rewritten/failed
answers discard it. Stop/disconnect cancels generation, review and prefetched
audio. Clients reuse the opening and synthesize only the remaining segments.
Muted requests do not prefetch audio. Regional/complex-formatted speech retains
its existing preparation and full verification. Models, prompts, voice and speed
are unchanged; no extra chat-model calls are added. An unused prefetch can still
incur bounded TTS cost before cancellation. Early text remains intentionally
unavailable while homework approval is required.

## Tutor curriculum retrieval

Student Unit Tutor and the teacher AI Assistant reuse indexed chunks and
document names for repeated questions from the same account and unit. The
process-local cache expires after 60 seconds, coalesces concurrent reads, and
uses least-recently-used eviction with a 32-entry / 16 MiB serialized-data
budget. Oversized and empty materials are returned normally but not retained;
failed reads are retried on the next request. No questions or AI answers are
stored in this curriculum cache.

Existing lesson/account checks, question embeddings, ranking, homework checks,
prompts and AI models remain unchanged. Curriculum creation, edits, visibility
changes, document uploads/indexing, deletions and bulk PDF publication invalidate
affected material and the existing Home Quick Sam class-context cache. Reads
that overlap an invalidation cannot restore an old cache entry.
Permanent school deletion clears curriculum caches before and after its database
operation, including on failure.

Invalidation is local to one backend process. Direct database edits or writes
from another process use the expiry fallback (60 seconds for Unit material;
the existing five-minute Home context expiry). A multi-instance deployment
would need shared invalidation before promising immediate cross-instance
refresh. Subject-wide Unit fallback and other learning/game retrieval paths
are unchanged. This backend-only change serves both web and mobile; it requires
backend deployment, not an app release.

Run `TS_NODE_TRANSPILE_ONLY=1 node --test -r ts-node/register src/shared/curriculum-material-cache.test.ts src/chat/chat.performance.test.ts`.
The latency regression compares cold and warm reads with a stubbed model and
simulated database delay; it is not a production speed guarantee.

## Class timetables

Before deploying the timetable interfaces, apply
`db/migrations/20261203_class_timetables.sql`. It creates a new service-role-only
table with RLS enabled; it does not change existing tables or policies.
The school must set its Progress Graph dates first. Timetables are associated
with those exact dates, so changing the school period starts a separate
timetable; previously saved periods remain in the database.

Teachers assigned to a class can edit its timetable in Class Records. Registered
subjects are suggested, and custom subjects or breaks can be added. Each save
replaces one displayed weekday for the chosen duration: that date, that
weekday in the week or month, or that weekday throughout the school period.
More specific schedules take precedence (day, week, month, then school
period). Removing a temporary schedule restores the next applicable schedule.
Saves use a version check to prevent overwriting another teacher's changes.
Students can open Class Schedule in School Services; use Refresh schedule to
retrieve changes made on another device.

## Sam language behavior

Sam keeps written explanations for non-language subjects in English. Regional
language subjects can be explained in that subject's language; English-subject
explanations stay in English. Requests such as "Explain in Telugu" select voice
playback language, with English plus Indian languages supported.

`POST /chat` and `/chat/quick` return `speechLanguage` and `speechSubject`; clients
pass these as `targetLanguage` and `subject` to `/chat/tts-audio`. Non-language
subjects use original, everyday regional explanations with familiar English
technical terms where natural, without an English-word quota,
literal translation or bilingual glossaries. Language subjects
keep proper subject-language vocabulary and quotations. A language-only follow-up
continues the previous student concept for retrieval and homework checks; a new,
unrelated concept is still checked against the existing source boundaries.
For non-language subjects, speech-language clauses are removed from the written
tutor's current question and user history, while the original messages still
determine voice language and are preserved in conversation storage. Thus asking
for Malayalam audio does not require Malayalam to be an enrolled subject.
Home Sam prioritizes excerpts from an explicitly named, visible class Unit so
other subjects' stronger embedding matches cannot crowd out that Unit.
Non-English playback generates one complete, originally phrased spoken explanation
from the approved teaching, then independently verifies meaning, facts and hint/refusal
boundaries using the existing LLM. Unsafe or malformed results are withheld with an error.
Home Quick Sam and Unit Sam call authenticated `POST /chat/speech-script` with
`text`, `targetLanguage`, `studentId` and `subject`, receiving `{ success: true, speechText }`.
They split the verified native script, not the English reply, and send its audio
segments to `/chat/tts-audio` with `speechPrepared: true` to avoid per-segment regeneration.
Whole-message callers can still prepare and verify inside `/chat/tts-audio`.
Preparation accepts at most 12,000 characters; a TTS segment accepts at most 2,200
characters. Regional explanations are never silently truncated; ask for a shorter
explanation if whole-message playback exceeds the segment limit.
This adds two model calls (generation plus verification), usage cost and startup
delay at regional playback time, not to the initial written reply. English needs
no speech-script generation or verification. No new provider or paid subscription
is added. Non-Indian voice languages are excluded. Support and pronunciation vary
by the configured provider; verify with native speakers before rollout.
Unit/source boundaries and exam access checks remain unchanged.

Home and Unit Sam now synthesize an opening segment of at most 160 characters
and prepare the next audio segment during sequential playback. Unit Sam uses
one request for short scripts and at most two for longer scripts. There are no
additional chat-model calls or model changes; splitting longer Unit audio can
add a small TTS request overhead. Both `/chat/speech-script` and `/chat/tts-audio`
abort model/provider work on disconnect, including unused prefetched audio.
Full reply approval and regional verification still precede playback.
`POST /chat/tts-stream` accepts the `/chat/tts-audio` body and identity checks but
returns raw `audio/mpeg` bytes as the provider produces them (JSON `502` if the
voice fails before audio starts). It uses the same model, voice, instructions and
speed, adds no model calls, and aborts the provider request on disconnect.
Deploy the backend changes with updated web/mobile clients; controlled startup
tests do not establish actual production latency or audio quality.

Web and mobile Home Sam speak a local greeting on ordinary opening, asking what
the student wants to learn. This greeting is excluded from model history and does
not issue a teaching request. Automatic Homework Help retains its immediate hint
request. The mic becomes a Stop button during speech preparation/playback and
cancels pending audio without muting later replies; typed chat remains available.

Sam's homework protection applies only to the latest released assignment in each
subject while it is unsubmitted and still active. Submitted work is explainable
only after one hour has elapsed since its latest submission/resubmission. Older
assignments and history-only work (four days overdue, matching the portal) are
explainable even if unsubmitted. Future scheduled assignments do not replace the
current one. Submission status is checked fresh using attempts, saved status and
local-feed submission markers and their timestamps. Legacy submitted/resubmitted
rows can use their saved update timestamp when no explicit submission timestamp
exists; assignment creation dates are never used as submission dates. If no
submission time can be verified, Sam reports that explicitly instead of treating
the homework as unsubmitted indefinitely. Linked Homework Help follows the same policy;
an old question that repeats a currently protected task remains restricted.
This changes Sam's explanation eligibility only, not submission/edit permissions.

This is a small NestJS-style prototype intended to provide a `/chat` endpoint that forwards prompts to a local LLM service and stores minimal memory via Supabase.

Quick start (development):

1. Copy `.env.example` to `.env` and fill values.
2. Install dependencies:

```bash
cd backend
npm install
```

3. Run in dev mode (auto-reloads):

```bash
npm run start:dev
```

The server starts on `PORT` from `.env` (default 3000) and exposes `POST /chat`.

### Mobile or email verification for manual school registration

The school's manual teacher/student registration accepts **either verified SMS
or verified email**, not necessarily both. A valid mobile number must still be
entered even when email is used for verification. India (+91) is selected
initially; other countries are available. Mobile numbers are validated with
`libphonenumber-js` and saved in international E.164 format.
Student date of birth is required, must be a real date and cannot be in the future;
email is optional for both teachers and students when registering by SMS.
Teacher registration also accepts optional `dateOfBirth` (`YYYY-MM-DD`); when
provided it must be a real, nonfuture date. It is saved in `teachers.date_of_birth`
and the local account fallback, and returned for the existing teacher edit form.
This uses the column in `20261117_school_phone_and_profile_fields.sql`; no
additional migration is required.
A parent/guardian contact may be used for students. Each registration requires
a new verification proof.

Before deploying the updated backend and website:

1. Apply `db/migrations/20261116_registration_phone_verification.sql`. It adds
   the approved nullable `teachers.phone` column and a new service-role-only
   `registration_phone_verifications` table. Existing rows and RLS policies are
   not changed. Also apply `db/migrations/20261116_registration_email_verification.sql`
   to create the new service-role-only email verification table. It does not
   alter any existing tables or policies. No migration is run automatically.
2. For SMS, configure backend-only `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and
   `TWILIO_VERIFY_SERVICE_SID` using your deployment secret manager. Create an
   SMS-enabled Twilio Verify service with six-digit codes and the default
   ten-minute validity. Enable the required destination countries and complete
   Twilio's sender/regulatory setup (including India requirements). Trial accounts
   may send only to approved recipients. Never put these credentials in web/mobile.
   The names beginning `AC_your_...`, `VA_your_...` and `your_actual_auth_token`
   shown in setup examples are placeholders, not usable credentials. Set actual
   values in the deployed backend's environment/secrets dashboard as well as local
   development configuration; editing a local environment file alone does not
   update hosting-provider secrets. Restart/redeploy the backend after changes.
   Provider failures report a validated numeric Twilio error code in the API
   error and server logs when available. Provider response messages, recipients,
   OTPs and credentials are never logged by this diagnostic.
3. Configure Twilio Fraud Guard and account/service sending limits before enabling
   real traffic. Backend resend/actor/number rate limits are process-local;
   Twilio's controls must also cover aggregate traffic across backend replicas.
4. For email, configure the existing SMTP mail service on the backend:

   ```env
   SMTP_HOST=your_smtp_host
   SMTP_PORT=587
   SMTP_SECURE=false
   SMTP_USER=your_smtp_username
   SMTP_PASS=your_smtp_password_or_app_password
   SMTP_FROM=AcademiX <your_verified_sender@example.com>
   ```

   Use the sending provider's required settings (port 465 uses TLS). For Gmail,
   use `smtp.gmail.com`, your Gmail address and an App Password if supported
   by your account, not your normal Google password. Respect provider sending
   quotas. Restart/redeploy the backend after changing settings. Never commit
   credentials or place SMTP settings in React/mobile. Email verification uses
   the same `EmailService` as school registration; no new mail dependency is
   required. Email-only verification does not call Twilio, and SMS verification
   does not require SMTP configuration.

School-admin-only endpoints:

- `POST /school/registration/phone/request`: `{role: "teacher" | "student",
  country: "IN", phone}` -> `{success, challengeId, expiresAt, resendAfter}`.
  `country` defaults to `IN`; phone may be national or international.
- `POST /school/registration/phone/verify`: same phone/country/role plus
  `{challengeId, code}` -> `{success, verificationId, phone, expiresAt}`.
- `POST /school/registration/email/request`: `{role, email}` ->
  `{success, challengeId, expiresAt, resendAfter}`.
- `POST /school/registration/email/verify`: `{role, email, challengeId, code}` ->
  `{success, verificationId, email, expiresAt}`. Email addresses are normalized
  by trimming and lowercasing.
- Both `/school/teachers/register` and `/school/students/register` now require
  `{phone, country}` and either `phoneVerificationId` or `emailVerificationId`
  alongside their existing payloads. An email proof must match the submitted
  email address. The UI sends only the selected, currently valid proof (email
  takes precedence if both contacts are verified). Student registration also
  requires `dateOfBirth` (`YYYY-MM-DD`).

Codes have at most five checks and a 60-second resend cooldown. Resending SMS
does not reset code expiry or attempt count. Email resends create a new challenge
and code; each challenge expires independently. Only a keyed hash of an email OTP
is stored, never its plaintext code. An approved proof expires after
ten minutes and is atomically consumed before registration; it is bound to the
school, admin, role and contact (plus country for SMS). Proofs survive backend
restarts and cannot be reused concurrently across replicas. Email code hashes
use the existing backend JWT signing secret; rotating it invalidates pending
email codes. Changing a contact clears only that contact's verification; a valid
proof for the other contact can still authorize registration.
Manual registration checks login IDs case-insensitively within each role, across
schools, using the existing unique login indexes. A teacher subject can only
be assigned once per class in a school. The check treats `Mathematics`, `Math`,
`Maths`, and the legacy misspelling `Mathamatics` as the same subject without
renaming existing records. A detected conflict returns
`{success: false, code: "REGISTRATION_CONFLICT", error}` before consuming
verification, so the admin can correct the form and retry. Concurrent teacher
registrations for one school are serialized within a backend process; the
subject/class check is not a database constraint across replicas.
An existing teacher email in the same school is also checked before consuming
verification. A confirmed duplicate insert rejection restores the proof for
the same contact without extending its expiry. Registration failures include `verificationToRenew: "phone" |
"email"` when the selected proof was rejected or already consumed. The web form
clears only that proof; an unaffected verified contact can still be used.
Expired verification rows can be removed by
periodic maintenance (`DELETE FROM public.registration_phone_verifications
WHERE expires_at < now()` and the equivalent for
`public.registration_email_verifications`); they cannot authorize registration.
Email request limits are process-local as well; enforce aggregate mail quotas
at the SMTP provider when deploying multiple backend replicas.

Missing configuration, delivery errors and storage failures are explicit and
never treated as successful verification. There is no fake SMS/email OTP bypass,
including in local mock-database mode. Login is unchanged, and the contact
verification requirements apply only to the school's two manual registration
endpoints/forms. The mobile school-admin
placeholder remains unchanged.

Validate without SMS/email/database access:
`node --test -r ts-node/register/transpile-only src/auth/registration-phone.test.ts`
and `npx tsc --noEmit`. Tests mock all provider and storage operations; real
delivery still needs deployment configuration and live recipient checks.

### School mobile registration and verified profile editing

Apply `db/migrations/20261117_school_phone_and_profile_fields.sql` before deploying
these changes (after the existing contact-verification migrations). It adds the
approved nullable `schools.phone`, `teachers.date_of_birth`, and gender columns on
`teachers`, `students`, and `student_accounts`. It also creates a separate
service-role-only `school_registration_phone_verifications` table. Existing rows
and RLS policies are unchanged. No production migration is run automatically.

Owner school registration now requires **both email and SMS verification**.
India is the default country; other countries are supported. All school
registration endpoints still require the configured owner with TOTP MFA:

- `POST /auth/school/register/phone/request`: `{country, phone}`.
- `POST /auth/school/register/phone/verify`: `{country, phone, challengeId, code}`.
- `POST /auth/school/register/request-otp`: existing school details plus
  `{country, phone}`; sends the school email code and binds the pending details
  and mobile number to the authenticated owner.
- `POST /auth/school/register/verify-otp`: `{email, otp, phoneVerificationId}`;
  consumes the matching owner's one-use SMS proof before creating the school.
  The unchecked `/auth/school/register` endpoint now rejects requests and directs
  callers to this verified flow; it cannot bypass either verification.

The existing SMTP and Twilio settings are reused; both must be configured for
school registration. School email OTPs retain the existing in-process storage:
request a new email code after a backend restart, and route both email steps to
the same replica. If creation fails after verification starts, request a new
email code; if the SMS proof was consumed or expired, verify the number again.
Existing school login and teacher/student registration's either-channel rule
remain unchanged.

School admins can edit phone, email, gender and date of birth through the
existing teacher/student PATCH endpoints. Each **changed** contact requires its
own new OTP; unchanged contacts and personal-only edits do not need OTP. Include
`accountId` in the existing `/school/registration/{phone|email}/{request|verify}`
requests when editing. These proofs are bound to school, acting admin, role,
specific account and contact, and cannot authorize registration or another
account's edit. Send changed `phone`/`country`/`phoneVerificationId` and/or
`email`/`emailVerificationId` in the PATCH payload. Contact removal is rejected.
Omitted profile fields retain their existing values, including for legacy
accounts with no contact or DOB. DOB changes must be real, nonfuture ISO dates.
Gender supports `male`, `female`, `other`, or an empty unspecified value.
Updates preserve login credentials, teacher subject/grade rules and student
class reassignment; student profile updates are mirrored to both student tables.

Edit-form data is resolved field by field: saved roster details take precedence,
missing student fields are filled from the same school's `student_accounts` row,
and remaining gaps use the persisted local registration account. Teacher rows
also retain local registration fields when the database row is incomplete.
The same resolution is used for contact-change checks so unchanged recovered
contacts do not require OTP. No schema change or automatic data rewrite is
needed for this read-path repair. Details absent from every saved source cannot
be reconstructed.

### Teacher, student and school forgot password

Public endpoints (no auth guard) let a school admin, teacher or student reset
their own password:

- `POST /auth/password/forgot/request` with
  `{ role: 'school' | 'teacher' | 'student', loginId, channel: 'email' | 'phone', email? , country?, phone? }`.
  For `school`, `loginId` is the school login email. The email channel uses
  that address, and the phone channel uses the verified school mobile number
  (`schools.phone`).
  The entered email or mobile number must match a contact registered on that
  account. The response contains `challengeId` and a masked `destination`.
  Email codes are sent by SMTP and SMS codes by Twilio Verify, using the same
  configuration as registration verification.
- `POST /auth/password/forgot/reset` with
  `{ role, loginId, challengeId, code, newPassword, confirmPassword }`.

If the email does not match or no real email is registered (teacher alias
addresses such as `name+<loginId>@domain` or `<loginId>@teachers.local` are not
accepted), the error tells the user to verify with the registered mobile number
instead, and vice versa. The new password must be 8–128 characters and include
a letter, a number and a special character. It must also differ from the
current password. Password checks run before the code is checked, so a rejected
password does not use up a code attempt. Codes expire after 10 minutes and allow
5 attempts. Requests are rate-limited per client IP, account and contact.
Challenges are held in memory, so a backend restart requires a new code. The
existing teacher/student reset routines update both the database and local
login stores. School resets update `schools.password_salt`/`password_hash` and
the cached school login. They report an error, rather than falsely succeeding,
if Supabase is configured but the update fails. No schema change is required. Errors return
`{ success: false, error }` with the HTTP status.

### Mock test answer options

When teachers add a question (`POST /tests/:testId/questions`), the backend
shuffles its options and saves the remapped correct-answer index together with
them. Web and mobile therefore use the same saved order for teacher review,
student attempts and grading. Reopening or resuming a test does not reshuffle
options. Existing questions and explicit teacher edits keep their saved order;
no migration or client update is needed.

### Optional strict mock exams

Install `db/migrations/20261112_strict_mock_exams.sql` before deploying this
backend, then deploy the updated web/mobile clients. It creates two new
service-role-only tables with RLS enabled; existing tables and policies are
unchanged. No migration or production deployment is performed by tests.
The file-backed development database remains supported.

Teachers opt in with `strictMode: true` on `POST /tests/:testId/assign`, alongside
the required `startAt`/`endAt`. Existing assignments remain non-strict.
Assigned strict exams cannot be edited or rescheduled (Reuse creates a draft);
deletion is blocked until the schedule ends and results have finalized.

- `GET /tests/exam-access/current`: authenticated student's `{success, exams}`
  restrictions, scoped to their school/class. AI Tutor, Quick Sam, voice and
  game assistance are blocked server-side from scheduled start until submission
  or schedule end, including before opening the test. HTTP 423 represents an
  exam lock, not expired authentication. Student profile and support stay usable.
- Start/submit requests include `clientId`. Strict start restores the one
  authoritative session and answers rather than reopening an unpaused attempt.
- `POST /tests/attempts/:id/control`: `{clientId, action}` with `heartbeat`,
  `save` (+ `{answers: {questionId: optionIndex}}`), or `pause` (+ `reason`).
  Response: `{success, control, result}`; control includes status, revision,
  saved answers, deadline, server time and incident summary.
- Clients heartbeat every 5 seconds. An interruption pauses that student only.
  A 25-second heartbeat gap or another device also pauses the session when
  checked. Server-side compare-and-swap prevents races between saves, pauses,
  resumes and closing. Paused answers/submissions cannot bypass the lock.
- `GET /tests/:id/exam-students`, individual
  `POST /tests/:id/exam-students/:studentId/resume`, and bulk
  `POST /tests/:id/exam-students/resume-all` require the assigning teacher
  in the same school. Bulk resume returns `{success, resumedCount}` and only
  resumes paused students in that exam; active/closed sessions stay unchanged.
  Resuming never extends the original deadline.
- The monitor response includes `ended`, `endAt`, `serverNow` and `students`.
  At the scheduled end it returns an empty student list and `ended: true`;
  web/mobile also hide the monitor and its incidents using server-relative time,
  even if polling loses connection. Saved sessions, answers and results are
  retained; hiding the incident panel does not delete database records.
- At the deadline, only server-saved answers count. A 15-second sweep finalizes
  expired attempts even if both clients are closed, retries failed writes and
  recovers after backend restart. Client/teacher polling also finalizes them.

This is interruption monitoring, not OS-level lockdown or proof of cheating.
Network failures, system dialogs, calls and notification overlays can produce
incidents. Browsers/normal apps cannot prevent all app switches, external
devices, modified clients or screenshots. No camera, microphone surveillance,
clipboard contents or screen recordings are collected.

Validate with `npx tsc --noEmit` and
`node --test -r ts-node/register src/exams/exam-control.test.ts src/progress/learning-score.service.test.ts src/auth/security.test.ts`.

### Teacher account profile

The authenticated `GET /teacher/profile` response retains its existing envelope
and includes `gender`, `loginId` and normalized assigned `grades` for the mobile
profile dropdown. Grades use `resolveTeacherGrades`, including its local-account
fallback, rather than deriving assignments from student enrolment. Missing
gender/login ID are null; no password fields are returned. Existing database
schemas, RLS and account fallback behaviour are unchanged.

Validate without database access using
`node -r ts-node/register/transpile-only scripts/teacher_profile_test.js`
and `npx tsc --noEmit`.

### Teacher homework autocorrection

`POST /teacher/homework/:hwId/ai-grade` reads the latest submitted text/images
and the assignment's questions/worksheet images. The shared LLM service sends
multimodal OpenAI messages with image MIME types; configured Ollama vision
models remain supported. A working real model is required for grading:
ordinary chat retains its fallback, but autocorrection never accepts a mock or
service-error response as a grade.

Correction now uses two real-model calls: a draft followed by an independent
subject-aware review of the same original question, student text/images,
retrieved curriculum and private teacher criteria. The reviewer rechecks claimed
mistakes and can replace both score and feedback; a failed review never returns
the draft as a successful correction. Fully correct work must not receive
invented criticism, and a question's requested method takes precedence over a
grader's preferred method (for example, distributing multiplication first).

Both passes apply task-specific exam-marking profiles: language/literature checks
spelling, commas, sentence endings, grammar, script-specific conventions and
meaning, with short quoted errors and local corrections; mathematics checks
essential working and each shown step without requiring an arbitrary step count.
Science checks concepts, evidence, experiments and quantitative reasoning; social
subjects check facts, chronology, explanations and source evidence. Mixed tasks
combine profiles. New/custom subjects infer appropriate criteria from the actual
questions, teacher criteria and curriculum rather than requiring registration in
a subject list. Learner class is used when recorded on the assignment.

Visible diagrams, maps and graphs are assessed for correctness, required parts,
labels, connections, scale and clarity where relevant, not artistic talent.
Unreadable or cropped evidence requires manual review; the model must not claim
to inspect a diagram from text alone. Deductions follow supplied marking criteria,
remain proportional to the task, preserve method/partial credit, and do not count
the same underlying error repeatedly. Optional improvements are not deductions.
Feedback stays concise using short numbered points for distinct errors (grouping
repeats), rather than omitting errors to fit a fixed sentence limit.

The draft supplies up to 32 numerical equalities copied from the student work.
The backend checks supported arithmetic exactly using reduced integer fractions:
integers/decimals, parentheses, unary signs, and `+`, `-`, `*`, `/` (also `×`, `÷`,
and `−`). No code evaluation or floating-point rounding is used. Unsupported or
ambiguous notation is explicitly unverified, not marked wrong. The reviewer must
confirm each extracted expression against the original work; numerical equality
alone does not prove the method or conceptual answer is correct. Algebra,
diagrams, OCR/transcription and subject reasoning still require model/teacher
judgment; this is not a guarantee of error-free AI marking.

Only these grading calls request JSON and a 4096-token output budget. The
configured Luna model uses medium reasoning without incompatible temperature
settings; other model overrides retain their existing parameter compatibility.
Ordinary chat/Sam settings remain unchanged. Verification adds one AI request,
latency and usage cost per correction.

The response remains `{success, score, feedback}` on success or
`{success: false, error}` when images cannot load, handwriting/context is
unreadable, or the model fails to provide a valid 0-100 score and feedback.
All submitted pages (up to the existing six-image client limit) are included.
Teacher assignment image caches refresh when notes or URLs change.
Autocorrect is review-only; the existing grade endpoint publishes the teacher's
confirmed score. No schema/RLS change is needed. Deploy this backend for both
the website and app to gain image-based correction.
The enhanced marking profiles also apply server-side to existing assignments and
installed clients, without changing their saved private guidance or API contract.

Validate with `npx tsc --noEmit` and
`TS_NODE_TRANSPILE_ONLY=1 node --test -r ts-node/register src/controllers/teacher-homework-grading.test.ts src/llm/llm-model-migration.test.ts`,
plus `node -r ts-node/register/transpile-only scripts/homework_ai_grading_test.js`.
Fixtures intercept all model/image networking; they verify payloads and
failure handling, not live model handwriting-recognition accuracy.

### Pasted curriculum lesson content

School-admin-only `POST /curriculum/lessons/:lessonId/content` accepts
`{content}` for a lesson belonging to the authenticated school. The manual school
curriculum form can use pasted text without a PDF, or text alongside its PDFs.
Content must be nonempty and at most 200,000 characters. Original Unicode text is
stored as a UTF-8 `.txt` document; the existing chunk/embedding pipeline indexes
it under that lesson only. No PDF parser or model segmentation is needed.
Indexing errors return `success:false`; the web form removes its newly created
lesson and retains the draft on failure, reporting any cleanup failure explicitly.
Normal document/lesson APIs serve the result to existing web/mobile clients.
No schema or RLS changes are needed. Validate with the curriculum fixtures below.

### Teacher AI Assistant

The website and mobile teacher assistant use the existing `/chat` API with a
server-derived `teacher-<teacherId>` actor. Chat, history and voice endpoints
accept authenticated teachers as well as students; Quick Sam and student
learning exercises remain student-only. Teacher actor/conversation IDs must
match the authenticated account, and the selected unit must belong to that
teacher. Unit titles/subjects come from the verified curriculum record.

Teacher replies use a teacher-facing prompt and the selected unit's indexed
documents, including question banks. Images and follow-up history are supported.
Replies request Markdown structure and LaTeX fractions/equations for the shared
student/teacher renderers, preserving regional-language text in its native script.
The updated website and mobile teacher interfaces do not display suggestion chips.
Teacher history uses the existing file-backed chat snapshots, not student UUID
tables. Teacher chats do not update student homework, orchard activity or mastery.
Model/source failures remain explicit; they are not replaced with canned replies.
Deploy the backend to restore access for existing website and mobile clients.
No database migration or API URL/CORS configuration change is required.

Validate with `npx tsc --noEmit` and
`TS_NODE_TRANSPILE_ONLY=1 node --test -r ts-node/register src/chat/chat.performance.test.ts`.

### Supplementary curriculum PDFs

Adding a PDF (or pasted text) to an existing unit preserves its current
flashcards, card IDs, student review schedules, orchard mastery, and saved game
sessions. Upload-triggered flashcard and arcade Quiz Rush generation reads only
the new document and appends questions not already present in the deck.
Duplicate checks ignore question casing, whitespace and trailing sentence
punctuation; they do not promise semantic matching of differently worded questions.
Existing stories and story completion remain unchanged.

Generation is queued per unit in each service process so overlapping uploads
check the latest saved deck before appending. Generation failures are logged and
leave existing cards intact; they do not invalidate an otherwise indexed upload.
Explicit force-generation and PDF/unit deletion remain separate operations:
this protection does not change deletion behavior or recover previously lost
progress. Deploy the backend for both web and mobile; no app update or migration
is required.

Validate with `npx tsc --noEmit` and
`TS_NODE_TRANSPILE_ONLY=1 node --test -r ts-node/register scripts/curriculum_supplementary_upload_test.js`.
Fixtures use only in-memory data and stubbed model responses.

### Multi-lesson curriculum PDF import

School-admin-only `POST /curriculum/pdf-import/preview` accepts `{teacherId,
subject, className, fileName, data}`. The authenticated school determines scope;
the teacher must teach that subject/class. It returns a private 15-minute preview
with detected lesson names, source page ranges, continuation numbers and excluded
pages. `POST /curriculum/pdf-import/publish` accepts `{previewId, confirmed:true}`.
Source boundaries cannot be changed by the client; publish is idempotent.

The new workflow uses modern PDF.js (Node >=22.13 required; Docker uses Node 22)
without upgrading the legacy manual-upload parser. It preserves physical blank
pages, identifies top-level unit/chapter/numbered headings, checks every page's
headers for missed units with a real model, validates boundary excerpts and
source-anchored titles, then verifies each physically split PDF against its source
pages. Covers/contents and recognized end-matter are explicitly excluded.
An admin must also review the preview: model checks are not a guarantee of perfect
semantic segmentation. Unclear/shared-page boundaries or scanned teaching pages
fail safely; OCR/manual uploads remain necessary for those documents.

Limits: 15 MB, 400 pages, 50 units; eight active previews per backend process.
Previews are in memory, so a restart/different worker requires re-analysis.
All embeddings/documents are prepared before publication; only newly generated
lesson IDs/files are rolled back on failure, without resequencing older lessons.
Existing records are fingerprinted to reject concurrent changes, and scoped
in-process publication blocks conflicting curriculum edits. Visibility is
published in one batch only after all unit documents/chunks have been saved.
Normal lesson/document/visibility APIs serve the web/mobile clients unchanged.
No schema or RLS changes are required.

Run `npx tsc --noEmit` and
`node -r ts-node/register/transpile-only scripts/curriculum_pdf_import_test.js`.
Tests generate actual PDFs and check page/content isolation, continuation,
app API compatibility, scope, duplicate/uncertain units, rollback and idempotency.
Model responses are fixture-controlled; live accuracy requires representative
school PDFs and administrator review.

### Homework help in Home Sam

`POST /chat/quick` accepts an optional `homeworkId` alongside the existing
message/history payload. The server loads the student's own assignment and
checks current submission attempts on every turn; it rejects inaccessible or
already-submitted work. Local-feed fallback remains supported. Teacher worksheet
images (up to six) are included; partial image-loading failures are explicit.

Homework help always stays hint-only: calculations/tasks get one small guiding
clue; conceptual tasks get a short memorable story and a check question, never
a ready-to-submit answer. Follow-up history cannot override these system rules.
Facts/formulas still come only from the assigned subject's uploaded class
materials; missing materials do not unlock general-knowledge answers. This mode
requires a real model and surfaces model failures, rather than accepting mock
responses. Existing `/chat/quick` authentication and scheduled-exam tutor locks
apply unchanged. No schema/RLS change is needed; deploy this backend with the
updated clients.

Run `npx tsc --noEmit` and
`node -r ts-node/register/transpile-only scripts/homework_sam_help_test.js`.
Fixtures verify request scoping, prompt rules, submission rejection, worksheets
and exam guards without live networking; they do not measure real-model pedagogy.

### Class attendance

Apply [the attendance migration](db/migrations/20261119_class_attendance.sql) in
Supabase before deploying attendance. It adds a service-role-only table and
does not modify existing tables or policies. Teachers share one daily register
per assigned class. Both attendance endpoints reuse the school's Progress Graph
dates; roll-call dates follow the graph's Asia/Kolkata calendar. Students only
see their own attendance. The percentage is present days divided by days with
a saved mark for that student; unrecorded days do not count.

For signed leave requests, apply
[the leave migration](db/migrations/20261203_student_leave_requests.sql), then
[the unique-date migration](db/migrations/20261204_leave_request_unique_student_date.sql)
before deploying the updated backend. The second migration stops without
changing data if duplicate student/date requests already exist across classes;
review and resolve those records before retrying. It does not delete requests.
Teacher notification indicators expire after the following school day, while
stored requests remain available for review. No migration runs automatically.

#### Handwritten leave photos

After the leave and unique-date migrations, apply
[the private-photo migration](db/migrations/20261204_student_leave_photos.sql)
**before deploying the updated backend**, including its leave-list endpoints.
It adds a service-role-only table with RLS and a new atomic photo-submission
function; existing tables, policies and leave functions are unchanged.
No migration runs automatically.

`POST /progress/leave` accepts an optional
`photo: { fileName, dataUrl }`: one JPEG, PNG or WebP, up to 2 MiB decoded,
with a file name up to 120 characters. The typed message may be empty when
a photo is attached; the parent's drawn signature is still required and is
not independently verified. Photo storage, the request and any saved absence
update succeed or roll back together. Duplicate dates, school/class restrictions,
attendance totals and teacher corrections retain their existing rules.

Student web/mobile offer camera and photo-library choices, preview and removal.
Browser camera access requires HTTPS/localhost and permission; larger website
photos are resized before the final 2 MiB check. Native picks request a resized
image and reject any result still over the limit. Test permissions and camera/
gallery flows on real Android/iOS devices before rollout.

Leave lists return `hasPhoto`, never image bytes. Authorized, no-store
`GET /progress/leave/:leaveId/photo` and
`GET /teacher/attendance/leave/:leaveId/photo` load the photo on demand for
the student or teachers assigned to its class in the same school.
There are no public upload URLs. Students open photos from request history;
teachers open them from the student's attendance details. Email notices do
not contain the request photo, message or signature.

#### Absence emails

Apply [the delivery-state migration](db/migrations/20261204_absence_email_deliveries.sql)
before deploying absence emails. It adds only a service-role-only table; it
does not alter existing attendance/leave tables, functions or policies.
The existing SMTP settings (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`,
`SMTP_FROM`) power delivery. Restart the backend after configuring SMTP.
`ABSENCE_EMAIL_SCHEDULER_DISABLED=true` disables these emails without changing
attendance or leave submission. No new API path or client-supplied recipient
is used.

Successful attendance/leave writes trigger a background scan, and the backend
also scans every minute and on startup. Only the current Asia/Kolkata date is
eligible. Future leave requests wait until 9:00 AM on the absence date, with
same-day catch-up after downtime; requests made today and saved absent marks
are eligible immediately. Past-date edits and unrecorded days without a leave
request do not generate notices. Current school/class and attendance are checked
again before sending; an explicit present mark overrides a leave request.
Emails include student name, class, school name and date, not the private leave
message or parent signature.

Durable unique student/school/date claims suppress repeat notices across workers,
restarts and attendance edits. Failed attempts retry every 15 minutes only on
the absence day. SMTP acceptance is not proof of inbox delivery or email ownership.
If an email is accepted but its database confirmation fails, or a worker stops
while a row is `sending`, verify the provider's delivery logs before resetting
that row to `failed` for a same-day retry. Uncertain sends are not automatically
replayed, avoiding duplicate notices.

`GET /progress/leave` includes the signed-in student's `notifications` guidance:
their registered email, whether delivery is configured, and missing-email
or contact-loading errors. Contact details reuse the registration-profile resolver.
Student web/mobile pages do not display the informational absence-email card.
Notification delivery, visible leave errors and the expandable message editor's
existing 2,000-character/signature contract are unchanged.
WhatsApp/SMS attendance delivery is **not enabled**: registration SMS OTPs are not
a general messaging sender. Business sender/template setup and recipient opt-in
are required before adding those channels; a registered mobile number alone
does not prove WhatsApp availability or permission.

Validate with `npx tsc --noEmit` and
`TS_NODE_TRANSPILE_ONLY=1 node --test -r ts-node/register src/notifications/absence-email.test.ts src/controllers/attendance.test.ts`.
Tests stub SMTP and storage; they do not send real messages or apply migrations.

### Schoolwork updates in Sam

Home Sam answers questions such as “What homework is due today?”, “Did I
submit my Science homework?”, “How did I do on my mock tests?” and “How is my
progress graph looking?” directly from the signed-in student's records. “Today”
uses the configured school-day default (`PUSH_DEFAULT_TIMEZONE`). The Learning
Power trend comes from the same calculation as the Progress page. Unit Tutor
shows homework linked to the selected Unit and redirects other work or
account-wide results to the relevant Unit or Home Sam.

Status replies are formatted by the backend without model generation or
worksheet OCR. Homework help still goes through the existing answer review.

### Student record analysis and weak-Unit coaching

`src/chat/student-insights.service.ts` builds a read-only record of the
signed-in student's own data: graded homework and teacher feedback, mock tests,
report cards, their own class leaderboard rank, Progress, Orchard, rewards and
streak, attendance, leave, timetable, calendar, support tickets and the school
services list. It never includes other students' names or marks, or the
teacher-only `gradingGuidance`. Sources that fail are listed as unavailable.
Records are cached per student for 90 seconds.

- Home Sam uses the record for questions such as “What are my strengths and
  weaknesses?”, “What is my rank?” or “Train me on my weak areas”. Training
  requests steer curriculum retrieval toward the weakest Units. Subject
  vocabulary such as “weak acid” is not treated as a personal question.
- Unit Sam treats a Unit as weak when its latest teacher-graded homework is
  below 75%. Sam starts from the teacher's feedback and asks check questions.
  The model never declares mastery by itself. A separate check verifies each
  answer and stores the result as `samCoach` in the AI message metadata, so no
  schema changes are needed. Mastery needs 4 correct answers, including 4 of
  the last 5. Sam then recommends the next weak Unit in any subject. A newly
  graded homework for that Unit restarts coaching.
- Locked-homework protection and redirects run before the record is used.

### Assigned-homework answer protection in both Sam chats

AI Tutor (`POST /chat`) and ordinary Home Sam (`POST /chat/quick`, even without an
Ask Sam button/homework ID) now verify draft replies against locked assignments.
The review includes image questions, paraphrases, short follow-ups and prior
conversation context. Tutor follow-ups retain the previous worksheet images.
Definitions/formulas/constants can themselves be the requested answer: describing
an angle sum as "half a turn" or demonstrating the same constant with another
triangle is not an acceptable hint.

Only small first-step/concept hints are allowed for calculation/practical tasks.
Theory help uses a memorable story about one underlying idea, not a finished
paragraph or a complete answer disguised as a story. A flagged draft is discarded,
rewritten with the concept-only prompt and reviewed again. A second unsafe draft
is withheld with an explicit homework-help boundary and a starter question.
Reviews request JSON mode from OpenAI/Ollama and retry malformed review output
once. Persistently invalid/unavailable reviews fail explicitly; unchecked answers
are never returned on that path. Tutor errors use the existing
`{success:false,error}` envelope rather than an uncaught generic HTTP 500.
Only the approved reply is used for chat persistence and voice.

Submission lookups are scoped by student ID, not an `IN` filter containing local
homework IDs (which may be invalid for Supabase UUID columns).
Assignment/submission reads are fresh rather than cached, and no longer select
only the latest 6/20 entries. Successful teacher-worksheet transcription is cached
by assignment and attachment URLs; transcription failures are not cached as empty
questions. Local-feed assignments still merge with DB rows. A failed guard lookup
blocks ordinary chat; explicit Homework Help can keep using its independently
verified assignment/submission context. The existing one-hour post-submission
lock, lesson/source boundaries, conversation IDs and scheduled-exam guard remain.
Reviews add model calls only when locked homework exists; this can increase reply
latency. Both web and mobile use the same backend protection without client changes.

Validate with `npx tsc --noEmit`,
`node -r ts-node/register/transpile-only scripts/homework_sam_help_test.js` and
`node --test -r ts-node/register/transpile-only src/chat/chat.performance.test.ts`.
Fixtures inject unsafe drafts and test image/follow-up blocking, story rewrites,
fresh/all-assignment lookup, review failures and persistence. They do not prove
perfect semantic detection by the deployed model; live school examples still
need checking after backend deployment.

### AI Tutor reply latency

`POST /chat` starts independent profile, message embedding, memory, history,
snapshot and selected-lesson/chunk reads together. Subject-scoped homework
checks overlap with those reads when the subject is already supplied; otherwise
they use the subject resolved from lesson metadata. All required context and
homework checks still finish before calling the model. Lesson document coverage,
topic boundaries, conversation IDs, history fallbacks and response shapes are
unchanged, so this benefits both web and Flutter without client changes.

Snapshot/message persistence, reply embeddings, Orchard activity and mastery
updates remain asynchronous after generation. No shared answer cache, shorter
context, weaker homework checks or model/provider change is introduced.

Validate with:
`node --test -r ts-node/register src/chat/chat.performance.test.ts`
and `npx tsc --noEmit`. The regression includes a simulated-latency budget and
tests context, locked homework, history failures and slow persistence.
Its timing is not a production/model latency measurement. Deploy the backend
for these improvements to reach the live app; provider generation time and
first-time homework-image transcription can still dominate a reply.

Database backups
----------------

`bash scripts/backup_db.sh` creates a PostgreSQL custom-format `.dump` archive,
not the old `.sql.gz` format. Set `BACKUP_DATABASE_URL` privately (preferred)
or use the existing `DATABASE_URL`; quoted URI values are supported. Credentials
are passed through private process/container environments, never command-line
arguments. Remote connections require certificate and hostname verification.
For Supabase use the project's CA certificate with `--ssl-root-cert /secure/ca.crt`.
On IPv4-only servers use the exact **Session pooler** hostname from Supabase's
Connect dialog, port 5432, and the pooled username. HTTPS project URLs, API keys
and Supabase account-login passwords are not PostgreSQL credentials.

The runner writes into a private temporary directory, checks the `PGDMP` header
and `pg_restore --list`, then atomically publishes the archive. Failed/invalid
dumps cannot produce a success-shaped empty backup. `--s3-uri s3://BUCKET/database`
uploads with SSE-S3 encryption, downloads the object again and checks SHA-256
before reporting offsite success or pruning old local archives. S3 retains seven
days; the production runner retains local archives for one day after verified
upload. Upload failures preserve the completed local archive and fail explicitly.
New backups are gitignored; old tracked backup files are not proof of recovery.
The two historical July SQL gzip files were found to contain zero uncompressed
bytes and must not be used as restore points.

This is a full logical database dump, not a physical database snapshot or PITR.
It includes accessible database schema/data/policies/grants, but not cluster roles,
Supabase Storage file contents or files on EC2. Managed roles/extensions must
exist in a compatible restore target. Chat `conversation_snapshots` are application
history, not disaster-recovery backups. Database archives and EC2 snapshots are
independent and are not an atomic cross-system recovery point.

See [AWS backup setup and recovery](../infra/aws/README.md#daily-backups) for
schedules, deployment, monitoring and restore procedures. The existing four-table,
unpaginated `backup_via_rest.sh` export is **not** a complete backup and is not
used by the daily job.

Tests use only a disposable local PostgreSQL cluster:

```bash
PYTHONDONTWRITEBYTECODE=1 python3 scripts/test_backup_db.py -v
```

They perform a real fixture restore, verify data/RLS/grants, and check corrupt
archives, failed dumps, upload/download checksum failures, credential redaction
and Docker timeout cleanup. Production's per-run catalog/checksum validation
does not prove a full production restore; rehearse recovery on an isolated
compatible target before relying on these archives for disaster recovery.

Supabase Advisor security hardening
----------------------------------

The 15 "RLS Disabled in Public" alerts and the invitation-token "Sensitive
Columns Exposed" alert are database access configuration findings, not CVE IDs.
The targeted migration is
[`db/migrations/20261110_supabase_advisor_hardening.sql`](db/migrations/20261110_supabase_advisor_hardening.sql).
It enables RLS and revokes both table and column privileges from `PUBLIC`,
`anon` and `authenticated` on the 15 reported tables. No data, columns or
existing policies are dropped or rewritten. These tables are accessed through
the NestJS API, not directly by web/mobile Supabase clients.

Before applying:

1. Confirm the **deployed** backend has `SUPABASE_SERVICE_ROLE_KEY` and the
   existing `SUPABASE_JWT_SECRET` configured. Never put either key in a client
   build. The local mock database remains supported; anonymous database access
   is not a substitute for server credentials.
2. Save the current metadata from
   [`db/verify_supabase_advisor.sql`](db/verify_supabase_advisor.sql) in the
   correct project's Supabase SQL Editor, and review its existing policies and
   grants. Take a normal database backup before production changes.
3. Execute **only the targeted migration** in SQL Editor as the database
   administrator. It is transactional/idempotent and aborts if an expected
   table is absent, backend privileges are missing or inherited client grants
   still expose a table. Do not rerun the old policy scripts: they replace
   policies and are not required here.
4. Rerun the verification query: all 15 tables must have `table_exists` and
   `rls_enabled` true, `anon_access` and `authenticated_access` false, and
   `backend_access` true. Existing policy counts must be unchanged. Rerun
   Supabase Advisor and check login/invite acceptance, chat history, tests,
   flashcards, Quiz Rush, stories and rewards in both clients. An anonymous
   request for `registration_invites?select=token&limit=0` must be denied,
   while the server's service-role request must still succeed.

The backend additionally verifies JWT signatures with HS256, subject and expiry;
missing signing configuration fails closed for production or a configured
Supabase deployment. Mock-only development uses an unpredictable process-local
signing key, so local sessions must log in again after a restart. Unsigned and
fixed-development-secret tokens are not accepted. Owner Supabase MFA validation
is unchanged.

Student reward, test-attempt, progress-write and settings-write operations reject
another student's ID. Teacher test authoring/answer-key access requires ownership
and the same school. Student test lists/start requests are limited to assigned
tests in their school/class, regardless of the requested list filter. Legacy
tests without school/teacher attribution are denied rather than exposed across
schools; review their attribution separately instead of broadening access.
Deploy the backend changes independently; the SQL migration does not deploy code.

Regression checks (no live database/application records are used):

```bash
node --test scripts/test_supabase_hardening.js
node --test -r ts-node/register src/auth/security.test.ts src/auth/owner-auth.test.ts
npx tsc --noEmit
```

The SQL test requires existing local PostgreSQL tools (`initdb`, `pg_ctl`) and
uses its own disposable Unix-socket cluster. It checks all 15 tables, actual
client denial/backend CRUD, unchanged policies/data, repeat application and
transaction rollback. It never uses `DATABASE_URL`.

Dashboard and report performance
--------------------------------

Dashboard profile and summary reads run concurrently where independent, including
the optional streak sources. Existing limits, class filtering, local fallbacks
and dashboard cache behavior remain unchanged. This speeds up the shared API
used by both the website and mobile app without changing its response contract.
The teacher dashboard overlaps roster, subject, announcements and invite reads,
then reads homework and progress concurrently after the roster is known.
Concurrent learning-score requests for the same student share one in-flight
calculation; completed results and failures are not cached. Different students
remain isolated, and all historical evidence and score formulas are unchanged.
No database schema, RLS or infrastructure changes are required.

Validate with:
`node --test -r ts-node/register src/controllers/dashboard.performance.test.ts src/progress/learning-score.service.test.ts`.

Orchard loading performance
--------------------------

An overview reads the curriculum once and reuses synchronized chapters for tree
initialization and mastery counts. Up to three subjects initialize concurrently;
independent summary reads run in parallel. Tree-detail requests initialize only
the requested subject, while school artwork assignments still use the full
allowed subject list. Growth rules, rewards, review ordering and response
contracts are unchanged.

Overlapping identical reads share an in-flight result per student/subject.
Initialization is serialized per student, and overlapping chapter synchronization
is shared per subject/class within the backend process. Completed results and
failures are not cached: later reads still synchronize uploads, renames and
withdrawals and calculate live decay. No migrations or RLS changes are needed.

Checks:
`node --test -r ts-node/register src/orchard/orchard.performance.test.ts src/orchard/orchard.mastery.test.ts src/orchard/orchard.assignments.test.ts src/orchard/orchard.constants.test.ts`
and `npx ts-node scripts/orchard_stage_smoke.ts`.
The performance tests assert query budgets and simulate 80 overlapping identical
requests and 80 distinct students using an in-memory database. They verify
isolation/concurrency, not production capacity; latency and database saturation
still need an authorized staging load test before an 80-user rollout.

Owner-only school registration
------------------------------

All school-registration endpoints require the configured Supabase owner and a
verified authenticator-app MFA session. Set `OWNER_SUPABASE_USER_ID` on the
backend; missing configuration disables school registration. Public school,
teacher and student login and invitation acceptance are unchanged.

See [owner setup, school registration and MFA recovery](../docs/owner-school-registration.md)
before deploying this change. Deploy the backend first, then the website.

Orchard chapter mastery
-----------------------

Both `GET /orchard?studentId=...` and `GET /orchard/:subjectKey?studentId=...` expose
`masteredChapters` (on each overview tree and on `tree` in detail).
This is the unique count of current-class uploaded chapters at stage index 7
(Golden Fruit), not `completedChapters` (which also includes ordinary Fruit).
Chapter growth reads are paginated and scoped to the student and subject.
Withdrawn lessons and growth rows from other classes do not earn acorns.
Both clients use this count for natural-tree fruit artwork; existing stages,
rewards and completion percentages are unchanged. No schema change is needed.
`npx ts-node scripts/orchard_stage_smoke.ts` tests all eight stages for Mathematics
and Science in a disposable file-backed database, including retention failures,
90% roots, independent growth and overview/detail parity. It never uses production.

Learning progress graphs
------------------------

### School-controlled graph dates

School administrators can set **Start date** and **End date** in the learning
calendar panel at the top of **Student Progress** in the school website.
`GET /school/progress/period` reads the saved range and
`PATCH /school/progress/period` saves `{startDate, endDate}` as `YYYY-MM-DD`.
Both endpoints require a verified school administrator; the school ID always
comes from the token, never the request body. Teachers/students cannot edit it.

Apply `db/migrations/20261112_school_progress_periods.sql` **before deploying
the updated backend**. This creates a new, service-role-only table with RLS
enabled, without altering existing tables or policies. No period is seeded.
The existing mock database persists this setting through its normal local store.
Read/write failures are explicit errors, not an unsaved success or silent default.

The range covers at most 24 calendar months and uses inclusive **India time
(Asia/Kolkata, UTC+05:30)** date boundaries. It applies to every student's overall
and subject daily/monthly histories in student, teacher and school reports,
including web/mobile subject detail charts. Partial first/last months use the
exact selected dates. Daily histories cover the complete selected period; long
histories reduce axis-label density, not the underlying points. Future points
are null rather than predicted scores. Without a saved range the previous
account-creation/April timeline remains unchanged.

As confirmed by the product requirement, these are **cumulative snapshots up to
each displayed date**: earlier learning is included, not reset at the start.
The current headline score, weights, momentum and exam-report journey do not
change. Past ranges show past snapshots even if the current headline is higher
or lower. Responses expose `graphPeriod` plus dynamic `trackingSince`,
`academicEndAt` and `academicEndLabel`. Saving refreshes the selected school
report immediately; open progress reports check for updates every minute, and
manual refresh also picks up changes. Only the school portal renders controls.

`GET /progress/learning-score` supplies the same daily/monthly histories to web
and mobile. Subject scores combine understanding (20%), tree growth (20%),
tests/mock tests (25%), practice (20%) and homework (15%), renormalizing weights
for components without evidence. Tree growth measures chapter stages from seed
to mastery, not just the number of completed chapters. Only current-class chapter
growth counts. Tests and homework now use actual assignment completion:

- Homework = unique submitted homework / assigned homework × 100. Grades do not
  affect this component; there is no fixed eight-submission target.
- Tests/mock tests = unique completed tests / assigned tests × average percentage
  marks on completed tests. For example, 35/100 completed with an 80% average
  gives 28/100, while 35/100 homework submitted gives 35/100.
- Retries count one test, using its latest graded result; homework resubmissions
  count once. Started/ungraded tests earn no completion credit.
- Only saved attempts linked to currently assigned tests count toward test marks
  and completion. Old unlinked `progress_metrics` test records, mirrored metrics
  and attempts whose tests are no longer in the assigned catalog are excluded.
  Their stored history is not deleted or rewritten.
- Both formulas apply to subject scores, overall dimensions and daily/monthly
  graph points. The existing component weights are unchanged.

`GET /progress` supplies the subject card's **Average Mock Test Score** from the
same latest saved result per test used by the test list, review and graph. The
card shows average marks only; the graph's **Test Scores** component additionally
applies completion. For example, one of two assigned tests at 80% shows an 80%
average card and a 40% graph component. No completed tests means no average card,
but assigned unfinished tests still contribute zero to the graph component.
General practice/activity metrics are not mock-test marks.

Assigned tests are paginated and scoped to the student's school and class,
matching the assigned test catalog (including school-wide tests without a class).
Draft/cancelled tests and future scheduled tests do not enter the denominator.
Homework uses the student's own current-class assignments, including pending work.
Assignment dates use `assigned_at`, then test `start_at`, then `created_at`.
Future assignments do not reduce older graph points. For legacy undated
assignments, the first known completion is used; uncompleted undated assignments
enter only the current snapshot. Deleted-parent homework completions are retained
as inferred completed homework assignments. Tests require a surviving assigned
parent and use its canonical subject, not a subject guessed from old metrics.
Without surviving assignment history, past obligation counts cannot be fully
reconstructed. No schema or RLS changes are made.

Results are linked to their parent assignment and dated by completion.
Legacy `local-test-*` IDs are resolved from the existing local
assignment feed, never sent to Supabase UUID filters. Database attempts take
precedence over local duplicates. Missing test assignment metadata earns no
academic test credit; database errors are surfaced, not presented as missing
or unattempted results. Catalog and attempt reads are paginated in both reports
and test listings.
Submission reports success only after confirming the saved result, and a
finalized result cannot be overwritten by resubmission. Expired attempts are
finalized from their persisted answers; no saved answers means zero marks.
Unsaved browser selections cannot be reconstructed, and no existing marks are
automatically replaced with unrelated historical progress metrics.
Homework assignments are read with `select('*')` and merged with the existing
student-scoped persisted local feed, supporting legacy databases without a
`homework.subject` column. Submitted/resubmitted/graded assignment records with
`submitted_at` provide completion evidence when no attempt row exists. Pending,
other-class and undated assignments earn no dated credit. Real attempts take
precedence; an ungraded assignment's default grade is not treated as zero.
Assignment grade snapshots apply from `graded_at`/`updated_at`, not retroactively.

Each graph point uses the same scoring formula as its current score. Orchard
activity and passed retention reviews replay the existing growth-engine effects
at their recorded dates; games are not needed to unlock a graph. Later game or
test activity does not proportionally rescale past understanding/tree growth.
Practice includes flashcards, revision/recall/application tasks and recorded
practice metrics. Unscored practice uses completion volume (20 tasks = 100%);
accuracy is used when available. Homework grades remain available in homework
records, but do not increase the completion component of the learning score.

The overall nine-dimension weights are unchanged. Understanding now explicitly
includes tree growth, and revision/consistency include non-game learning records.
The overall score is a separate nine-dimension composite, not an average of the
subject-card scores. Its day/month graphs retain the `/1000` scale; subject graphs
use percentages. Only currently registered subject trees contribute to overall
Orchard averages, preventing old removed subjects from diluting them.
Overall consistency includes homework, tests, practice and reward check-in dates
alongside Orchard activity. Historical sunlight is reconstructed from the same
14-day activity window and scale as the Orchard meter when a newer tree snapshot
would otherwise hide it. Later watering does not erase prior confidence evidence.
Assignment-level grades can complement an ungraded attempt at their recorded
grading date, while completion counts stay unique and old-class homework is excluded.
Mirrored test/homework metrics are not treated as practice. Historical generic
test metrics do not enter the mock-test average or assignment completion score.
Historical mutable snapshots (such as flashcard review totals or legacy growth
without a complete activity ledger) only apply from their last recorded update;
missing historical evidence is not invented. Future months remain null, and the
monthly window includes the current academic year, capped at 24 months.
No database migration or data seeding is needed. Deploy the backend to update both
clients' calculations.

Regression command:
`node --test -r ts-node/register src/progress/learning-score.service.test.ts`

Exam Results Journey
--------------------

The Progress page has one **Exam Results Journey** panel below **Each subject on
its own**, on web and mobile. It uses released report cards, not mock tests or
activity scores. Student, teacher and web school-admin progress views use their
existing identity-scoped report-card endpoints. Incomplete exams never become
graph points; a newly completed report appears on the next 60-second refresh
(or manual Progress refresh on the student screen).

Each exam contributes one point: total subject marks / total possible marks ×
100. A subject filter instead plots that subject's marks / maximum × 100.
This compares 25-, 50- and 100-mark exams fairly, and uses weighted totals rather
than averaging percentages when maximum marks differ. A true zero is plotted;
a subject absent from an exam is a gap, never a zero or an interpolated result.
Invalid marks show an explicit error. The panel does not modify Learning Power
or the homework/mock-test formulas.

The additive `createdAt` report-card response field comes from the existing
exam's `created_at`; no schema changes are required. Points run in exam creation
order, not the most recently edited/released-mark order. Legacy responses without
creation dates use the existing newest-first API order reversed. Changes to
marks replace the same exam point, and new exams extend the line. Trend badges
compare the latest two exams and first-to-latest, in **percentage points (pp)**.
One exam establishes a baseline without inventing a trend. Selecting an exam
shows its original subject marks, percentage bars and changes from the preceding
exam. Charts scroll horizontally for longer histories and support keyboard
selection on web.

Regression commands:
- Web: `CI=true npm test -- --watchAll=false --runInBand src/components/ExamResultsJourney.test.jsx`
- Mobile: `flutter test --no-pub test/exam_results_journey_test.dart`
- Backend release/scoping: `node --test -r ts-node/register src/controllers/school-progress.test.ts`

Orchard school tree assignments
-------------------------------

Apply `db/migrations/20261112_orchard_school_tree_assignments.sql` once **before**
deploying this backend. It creates one new school-scoped mapping table and a
service-role-only atomic allocator; it does not alter existing tables or RLS.
Missing migration/invalid allocation responses produce a visible Orchard error.

There are ten artwork themes: acorn, apple, cherry, orange, pear, mango, lemon,
peach, plum and strawberry. The first Orchard read assigns each registered subject
in that student's class a school-wide design. Registered base subjects prefer
their usual designs when unused; extra subjects prefer the four new themes.
All ten designs are used before reuse. After ten assignments, the least-used
design is reused (ties use fixed pool order). Different schools allocate
independently. Assignments persist across refreshes, new students, server restarts,
class changes and new subjects; an absent subject retains its mapping if re-added.
A later base subject uses an unused design if its usual design is already taken.

Only class-registered subjects appear in the student's Orchard. Reused artwork
does not share learning data: chapters, milestones, mastery, resources and rewards
remain keyed by student + subject. Overview and detail return the same assigned
`treeType`, natural `fruitType` and presentation metadata to both clients.
Existing global subject catalog entries are not rewritten. Development's
file-backed mock store uses the same allocation order and serializes local writes.
Strawberry returns `treeType: strawberry`, `fruitType: strawberry` and 🍓
metadata. The existing SQL allocator's legacy `coconut` slot is normalized on
read, preserving saved assignments without rewriting tables or policies.
The file-backed allocator uses the canonical strawberry key. Both clients use
strawberry-named asset folders and accept the old key for compatibility.
No additional migration is required.

Student technical support
-------------------------

Website Technical Query now provides operational help, saved glitch reports and
technician chats. Notifications use the existing SMTP service; the MFA owner
Support Inbox handles replies. Apply the new support migration before enabling
requests. See [student support setup and workflows](../docs/student-technical-support.md).

Public school enquiries
-----------------------

The login website has a welcome assistant for prospective schools. The public
bot is a curated feature guide (no LLM, database records or account access).
It explains personal AI tutoring, after-school learning, homework/exam practice,
progress reports, school-name/logo branding and feature development on demand.
Branding is offered through onboarding; custom scope, price and timeline are
agreed with the admin. The assistant does not promise unbuilt features are live.

**Setup, before enabling admin chat:**

1. Apply `db/migrations/20261110_school_enquiries.sql` **once** in the Supabase
   SQL editor. This independent migration creates three new enquiry tables and
   service-only functions. It does not alter school/account-support tables or
   their RLS. No support-migration prerequisite is needed for this migration.
2. Ensure backend `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` and the existing
   SMTP settings (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`)
   are configured. Never put the service key or SMTP credentials in the website.
3. Notifications go to the existing `SUPPORT_NOTIFICATION_EMAIL` override, or
   the configured default admin mailbox. The requester receives verification
   codes and admin-reply notifications at their verified email address.
4. Deploy backend first, then website. Existing CloudFront `support*` and
   `owner/support*` forwarding covers these endpoints; keep caching disabled
   and forward Authorization. No production deployment is performed by tests.

**Workflow:** visitor supplies name, school, email, message and explicit consent.
A random six-digit code expires after 10 minutes and allows five attempts.
Only its challenge-bound SHA-256 hash is stored. Verification atomically consumes
the code, creates the enquiry/message and a hashed 256-bit chat capability.
The browser remembers the private capability for up to 30 days (never in a URL).
Treat it as a secret; clearing browser storage loses access. Visitors with expired
or lost access can verify their email to start a new enquiry. A lost verification
response may require a new code/enquiry; consumed codes cannot be replayed.

Admin replies live in `/owner` → **School enquiries**, protected by existing
owner authenticator MFA. All enquiries identify their verified email and school.
Visitors reopen the welcome assistant → **Talk to admin** in the same browser
to read/reply. Email replies are **not** imported into chat. Messages persist
even if notifications fail; that failure is shown explicitly. Stable reply IDs
make write retries idempotent. Resolved enquiries reopen when a message is sent.

Public routes are `/support/public/chat`, `/code`, `/verify`, and
`/enquiries/:id` with `/messages` and `/notify`. Enquiry access uses
`Authorization: Enquiry <opaque-token>`, not a student/school login token.
Owner routes are `/owner/support/enquiries`, `/:id`, `/:id/messages` and
`/:id/status`. Threads paginate in 100-message pages; owner lists in 50-row
pages. Open views poll and pause while the browser tab is hidden.

Optional WhatsApp contact: apply `db/migrations/20261111_school_enquiry_whatsapp.sql`
once **after** the base `20261110_school_enquiries.sql` migration, before deploying
the updated backend and website. Do not rerun the base migration on installed tables.
The new migration adds nullable numbers and preserves existing enquiries and RLS.
Visitors select a country code and enter a national number, then separately
consent to WhatsApp contact. Web and backend use `libphonenumber-js/max` metadata
to validate country-specific lengths and numbering patterns, including countries
with variable-length numbers or shared calling codes. The API accepts normalized
international `whatsappNumber` and optional ISO `whatsappCountry`; older clients
can still send an international number without the country field. A stored number
signifies permission. This selector needs no additional database migration.
Email verification remains mandatory; the WhatsApp number itself is not verified.
The admin inbox and notification email show the number and a manual `wa.me` link.
No automatic WhatsApp messages are sent, and WhatsApp replies do not sync to chat.

Rate limits are process-local: 30 bot requests/minute and 5 code requests/10
minutes per socket IP, plus 3 code deliveries/10 minutes per email. Verification
attempts are also enforced atomically in PostgreSQL. Behind a proxy, the socket
IP limit may group visitors; arbitrary forwarded IP headers are not trusted.
For large public campaigns, configure edge abuse protection/distributed limiting.
Operators should periodically purge expired code challenges and define enquiry
retention/deletion procedures. The assistant warns visitors against sharing
passwords or student records and redacts common secret patterns; it is not a
general-purpose sensitive-data scrubber.

Validation: `node -r ts-node/register --test src/support/visitor.test.ts`.
SQL integration: run `scripts/school_enquiries_db_test.ts` with
`ENQUIRY_TEST_DATABASE_URL` set to a disposable localhost PostgreSQL database,
never production.

School student progress
-----------------------

The website's School Admin sidebar includes **Student Progress**. Administrators
can search students across their school, filter by class and view the same full
learning report and exam report cards used in the student and teacher portals.
This is read-only: it does not change marks or record student celebrations.

Authenticated, school-scoped endpoints:

- `GET /school/progress/students` returns the complete minimal roster and classes.
- `GET /school/students/:id/learning-score` uses the shared learning-score service.
- `GET /school/students/:id/report-cards` returns released results and pending exams.

Missing or different-school student identities are denied before report retrieval.
Roster queries read all database pages; report-card rankings also use the complete
class roster. No new tables, migrations or RLS changes are required. Existing
report-card tables must already be installed. Deploy the backend before the website;
the existing CloudFront `school*` behavior covers these routes.

Database migrations
-------------------

This prototype uses Postgres with the `vector` extension for embeddings. To run the provided SQL migration:

1. Ensure `DATABASE_URL` is set to your Postgres connection string (Supabase provides this in project settings).
2. From the `backend` folder run:

```bash
export DATABASE_URL="postgres://user:pass@host:5432/dbname"
bash scripts/run_migrations.sh
```

On Supabase you can also paste the contents of `db/init.sql` into the SQL editor and run it.

Supabase setup (quick)
----------------------

1. Create a free project at https://app.supabase.com and open the project.
2. In Project Settings → API copy the `URL` and the `Service Role` key.
3. Add environment variables to your `.env` (recommended) or export in your shell:

```bash
export SUPABASE_URL="https://your-project-ref.supabase.co"
export SUPABASE_SERVICE_ROLE_KEY="<your service role key>"
export DATABASE_URL="postgres://user:pass@host:5432/dbname" # optional for psql migrations
```

4. Run the SQL in `db/init.sql` using the Supabase SQL editor (Dashboard → SQL Editor → New query) or run the `scripts/run_migrations.sh` against your `DATABASE_URL`.

Notes about keys
- Use the `Service Role` key on the backend only (never expose it to clients). The server will prefer the service role key automatically.
- For client-side usage (mobile/web) use the anon/public key with restricted RLS policies.


Files added:
- `db/init.sql` — creates `students`, `messages`, `memories`, and `homework` tables.
- `scripts/run_migrations.sh` — helper script to run the SQL using `psql`.

### Student push notifications (mobile app)

Students using the Flutter app get real phone notifications through Firebase
Cloud Messaging (no SMS or email):

- **6:30 PM study plan:** pending homework count, what's due today or overdue, or a revision idea with Sam when nothing is assigned.
- **6:30 PM test reminder:** sent when a mock test opens or closes tomorrow.
- **9:00 PM recap:** that day's real activity on app or web (homework submitted, tests attempted, Sam chats, orchard, check-ins, progress), with praise and the streak, or a gentle nudge.
- **Instant pushes:** sent when a teacher assigns homework, first assigns a test, or posts an announcement. A future-scheduled test notifies the current class roster immediately if students have mock-test notifications enabled. Future-scheduled announcements are skipped.

Times use each phone's own timezone, and each type is sent at most once per
day per device. The scheduler runs inside the backend every minute. It catches
up until 21:00 for the plan and 23:00 for the recap after a restart.

Setup:

1. Run `db/migrations/20261118_student_push_devices.sql` in Supabase. It creates one new table and doesn't change any existing ones.
2. In Firebase console › Project settings › Service accounts, generate a private key. Set it on the backend as `FIREBASE_SERVICE_ACCOUNT_JSON` (raw JSON or base64). Alternatively, set `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL` and `FIREBASE_PRIVATE_KEY`.
3. Optional settings:
   - `PUSH_DEFAULT_TIMEZONE` (default `Asia/Kolkata`).
   - `PUSH_SCHEDULER_DISABLED=true` to pause the scheduler, for example on extra replicas.

On AWS, deploy the backend and apply the CloudFront `notifications/*` behavior
from [`infra/aws`](../infra/aws). Without that behavior, `academix.now` can
return the React website instead of the API. After CloudFront finishes deploying,
`curl -i https://academix.now/notifications/preview` without a session should
return HTTP 401 with JSON, not HTTP 200 with HTML. Then sign in on the Android
phone and use **More → Notifications → Reconnect** if permission is already
allowed. Send a test notification before assigning new homework.

Without Firebase credentials, everything except sending still works: device
registration, preferences and previews.

Student-only endpoints:

| Method | Path | Purpose |
|--------|------|---------|
| `POST` | `/notifications/devices` | Register or refresh this phone's token |
| `POST` | `/notifications/devices/remove` | Remove this phone's token (sent on logout) |
| `GET` | `/notifications/preferences` | Get the reminder toggles |
| `PATCH` | `/notifications/preferences` | Update the reminder toggles |
| `GET` | `/notifications/preview` | Get today's personalised messages and summary |
| `POST` | `/notifications/test` | Send a test push to this student's phones |
