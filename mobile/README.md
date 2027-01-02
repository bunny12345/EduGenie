# AcademiX mobile

The native app supports **Student and Teacher only**. School administrators use
the website; there is no mobile school portal. Restored school/unsupported-role
sessions show a web-only/unsupported notice and can sign out, never fall through
to the student portal. Web school administration and existing API/session
contracts remain unchanged.

## Visual Learning

The student player renders the same approved Unit scenes as the website.
For new illustrated versions, `scene.diagram` contains server-computed marks
and cue times. Flutter draws the construction, labels and movement from the
narration position, including after a scene change. Earlier versions without
marks keep their existing layouts. New long Units are split into selectable,
concept-oriented videos, each under one hour; progress is shared across parts.
Existing videos remain unchanged. Updated clients request all parts; older
installed apps show only part one and need an update to access the rest.
Rebuild the app to see the new illustrations and parts.

The progress bar can be tapped or dragged to any moment. Turning a phone
sideways, or tapping the full screen button, shows only the video. A tap shows
or hides the controls (they also fade after a few seconds of playback) and a
double tap plays or pauses. An Ask Sam window that is open stays beside it.

When the Unit has a question bank, the exam questions that the Mastery Path
assigns to a concept appear under the scene that teaches it: a question chip on
that chapter, a “Practise this concept” button while the scene is on screen,
and a count on the Chapters button. They are read from
`/chat/visual-lessons/:lessonId/questions`, pause the video and offer steps and
answers without the story option. Units without a bank show only the video.
Questions, worked steps, and answers use light text on dark cards in both app themes.

Run `flutter test --no-pub test/visual_learning_test.dart`.

## Student class leaderboard

The Report Card screen has a Leaderboard tab for the latest fully completed
class exam. Equal totals share a rank. The server returns classmates' names and
positions without their marks or percentages; only the signed-in student's
percentage is shown. A notice appears while a newer exam is incomplete, and the
last complete class results remain visible. Results refresh while the screen is
open. This requires the updated backend and a rebuilt mobile app.

## Navigation performance

Student read providers retain successful data for Home, homework/tests,
progress, rewards, calendar, library, settings, report cards, Orchard/tree detail,
Learning Report, Games, attendance, leave, timetable, notification previews,
support lists and curriculum/game unit pickers. Data lasts until sign-out or a
student/school/role change, including loads completed after leaving a page.
Reopening shows the snapshot while refreshing; pending preloads are shared
rather than duplicated. Pull-to-refresh, polling and mutation invalidation
remain active. Failed initial loads are not kept; refresh errors remain visible
without discarding a successful snapshot.

About 1.5 s after sign-in, two workers quietly preload page reads. Failures are
logged and pages retry when opened. Queued work stops on account change or shell
disposal. Nothing is saved to disk. Preloading never starts chats/audio, exams,
generated game rounds, check-ins, celebrations or permission prompts. The
Home/Services/More shell remains mounted as before.

The website similarly retains student page snapshots inside the current
dashboard, refreshing on each revisit. Backend Orchard
initialization and mastery reads are batched per student, with paginated mastery
and unchanged per-class curriculum synchronization. Learning Report queries read
chat activity metadata instead of message bodies/embeddings; scoring is unchanged.
The earlier query improvements require the backend deployment; expanded page
caching needs a website deployment and rebuilt mobile app, with no new backend
or schema changes. Cold visits, app restarts and uncached content still depend
on network/server latency; caching cannot make these requests instantaneous.

Run `flutter test --no-pub test/student_page_retention_test.dart`.

### Student Unit Tutor streaming

The Unit Tutor speed slider controls Sam's shared 0.6–1.8x playback rate,
including active voice, pending audio, queued segments and message Play Voice.
Speech and server-prepared openings are synthesized at 1x so speed is applied
only once, at playback. The waveform clock follows the selected rate. Home
Quick Sam retains its separate speed controls.

When entering AI Tutor without a preselected unit, the subject menu opens once
the student's registered subjects are available. Choosing a subject opens its
unit menu after that subject's list resolves, without automatically choosing a
unit. Empty/error lists show an explicit message. Existing unit/deep-link entry
points retain their selection and do not open a menu over the conversation;
chat, voice, exam restrictions and lesson scoping are unchanged.

The student AI Tutor shows incoming reply text progressively, including in the
Unit Sam caption. Partial text has no Play Voice action and is not added to chat
history. Stop, changing unit/subject, or a failed/incomplete stream removes the
partial reply. Final followups and existing voice playback use only the completed
approved answer.

Selecting a Unit now uses the website's first-visit introduction and next-day
continuation prompts through the same scoped chat API. Successful welcomes are
remembered per student/conversation and UTC day; same-day revisits do not repeat
them. Internal starter prompts stay hidden in both loaded and optimistic chat.
Failed history/welcome requests remain retryable, and Stop, Unit changes and exam
restrictions invalidate pending welcomes. The approved opening uses the existing
voice preparation/playback, without opening the microphone or voice overlay.
First introductions also record the existing Orchard `lesson` activity.
Rebuild the app to load this change; it does not update installed releases.

Each selected Unit also offers **Ask Sam** and **Mastery Path**. Mastery Path
uses the same server-side progress as the website, independent of Ask Sam.
The illustrated roadmap is built from the Unit's concepts. Students can revisit
lessons and passed checks without changing progress or clearing the current draft
or photo. The finish tree shows fruit after the existing Orchard credit confirms.
To test without installing a store build, run `flutter run -d chrome` from
`mobile/`, or open a locally served Flutter web build.

The circle-angle pilot adds an optional, animated original example to Maths
teaching steps that explicitly describe the centre/circumference theorem for
the same arc. The current example uses 100°; the renderer also supports reflex
angles. It offers playback and manual steps;
it does not recreate uploaded diagrams or solve a student's question. The
backend withholds the example while homework is locked or cannot be checked.
Existing progress is unchanged. The updated backend and a rebuilt mobile app
are required.
The sign-in page preload queue prioritizes discovering accessible Units and quietly prepares
their shared lessons, without waiting for Unit selection or starting progress.
Requests respect exam restrictions, account changes and portal disposal.
Opening Mastery Path
resumes progress or opens the first lesson without a separate Start button.
A preparation card explains when Sam is still getting the lessons ready;
failures show an error and retry control rather than an empty panel.
Queued preparation keeps polling, slowing from three-second to ten-second
checks instead of showing an error after three minutes. Leaving the panel
cancels polling. An opened Unit takes priority over queued background Units;
first-time generation can still take time, while completed templates are reused.
Students may type or attach a photo of handwritten work and must pass each
concept check and the final challenge for the Unit Mastered badge. Only a
completed path contributes to its Unit's Orchard roots. Raw photos are not
stored in the Mastery Path transcript. Deploy the backend and apply its
Mastery Path migration before distributing updated clients.
When the academic owner has uploaded a question bank for the subject, each
concept's lesson step also shows a **Questions you may get on this concept** panel
below the lesson (`QuestionBankPanel`, parsed by `models/question_bank.dart`).
Each question reveals simple steps one at a time (**Show me how** / **Next
step**, or **Show everything**), then a "Remember" hook, the exam-ready answer,
and **Teach me as a story** (`unitMasteryStory` in
`chat_api_service.dart`). While Sam is still preparing the questions, the panel
says so and re-reads quietly (4 to 10 second backoff for about two minutes, then
**Check again**), merging only while the same lesson step is open; leaving the
screen cancels polling and story requests. Locked homework withholds the panel.
Question-bank study is optional and never changes mastery, the badge or Orchard
credit. Apply the backend's `20261223_question_banks.sql` and
`20261225_question_bank_unit_scope.sql` migrations first; older backends simply
send no question bank and cannot accept Unit-specific banks. Native builds
still need separate authorization to distribute.
New adaptive paths show a short lesson per concept, with retrieval, application
and reasoning checks and a guided practice question when needed. After the mixed
challenge, three fresh review checks unlock 24 hours later. Only passing that
review awards the badge and Orchard credit. The matching Unit shows its badge
in the Orchard tree detail. In-progress legacy paths retain their original
completion criteria; adaptive paths require an updated app or the website.

Flutter browser builds use Fetch for `/chat/stream`, since Dio's default XHR
adapter buffers the whole response. All other browser requests and the native
Android/iOS Dio adapter are unchanged. Bearer headers still come from `ApiClient`;
Stop also aborts Fetch while waiting for more bytes. Rebuild/restart a Flutter
browser session to load this transport change.

Deploy the backend's `/chat/stream` endpoint before rebuilding the app. Requests,
bearer-token injection and conversation IDs are unchanged. Any locked homework
keeps the entire reply buffered until the existing safety review approves it;
Home Quick Sam and teacher chat are unchanged. No AI model or prompt changes are
included. This improves when text first appears, not necessarily full-answer or
voice completion time.

Unit Sam voice requests now opt into `prepareVoice: true` on `/chat/stream`.
The approved `reply` frame updates chat and full-screen captions before pending
opening audio finishes; only `done` completes the request. Matching plain English
opening audio is reused while the remainder is prepared, without a duplicate
opening TTS request. Short replies retain one whole TTS request. Stop preserves
approved text but cancels pending transport/playback; partial text stays transient.
Audio-bearing streams allow 512 KiB frames only for this opt-in. Ordinary text,
teacher and Home Quick Sam contracts are unchanged, as are models and homework
review. Regional speech still requires complete script generation/verification.
The opening uses the backend's MP3 clip through the existing MIME-aware player;
its avatar uses the existing procedural lip-sync fallback, while remainder WAV
analysis remains unchanged. Deploy backend voice-stream support before updated
clients and rebuild the app to load this feature. Source/browser changes do not
update an already-installed Google Play release.

Run `flutter test test/chat_api_service_test.dart test/tutor_stop_test.dart test/tutor_chat_formatting_test.dart test/talk_to_sam_audio_test.dart`.
Fetch adapter regressions run with `flutter test test/tutor_stream_adapter_test.dart`.
Its optional real-browser check uses `flutter test --platform chrome
--dart-define=TUTOR_STREAM_FIXTURE_URL=http://127.0.0.1:<port>
test/tutor_stream_adapter_test.dart`. The local fixture must accept the
`fixture-token` bearer token, allow CORS, send one NDJSON delta immediately,
then delay a successful `done` frame for more than one second.

Student shortcut animations decode at their displayed device-pixel width and
pause on hidden bottom-navigation tabs; tab state and animations resume when
reopened. Simultaneous identical teacher roster requests share the in-flight
response for the same token and filters. Completed results and failures are not
cached, so later requests still fetch fresh data.

Run `flutter test test/student_nav_shell_test.dart test/teacher_api_service_test.dart`.

## Teacher timetable editing

New timetable entries default to one hour. Changing the start also moves the end
until the teacher explicitly edits the end; custom durations remain editable.
Teachers open Edit day to add registered or custom subjects and can drag
between slots there to swap subjects.
Times use the shared wheel picker. A class must start and finish on the same
day; late starts may require an earlier start or shorter duration. Invalid or
overlapping entries and a missing duration are highlighted and brought into
view before saving. Students can refresh Class Schedule in School Services.
On opening the current week, the student schedule scrolls to today and briefly
highlights its border; the Today label remains visible and the week can still be
swiped. Today follows the timetable's Asia/Kolkata school date, and the
highlight respects reduced-motion settings.

## App updates

Student More and the teacher three-dot menu show the installed version.
On Android, Google Play checks the release available to that account and
shows an Update button only when an update is available. The available version
is shown as a build number because Play's in-app update API does not provide
the release name. Tapping Update opens Play's in-app flow, or the Play listing
if that flow is unavailable. Checks can be retried after an error and refresh
when the app resumes. iOS and other platforms show the installed version only.
Google Play must distribute this feature before it can check later releases;
verify on a Play-installed, opted-in test account with a newer eligible build.

## Optional strict mock exams

### Opt-in response timing

Run a diagnostic build with `flutter run --dart-define=PERFORMANCE_LOGGING=true`.
The default is off; an already-installed build needs rebuilding to enable it.
`client_performance` JSON entries in the Flutter/device console measure API
requests through response decoding, and unit Sam voice startup from a playback
request through the audio player's resume acknowledgement. Voice startup excludes
the preceding chat generation and is not an acoustic measurement of the first
sound from the speaker. It does not wait for the full recording to finish playing.
Errors/cancellations are recorded separately. No request bodies, questions,
recordings, identities, URLs or authorization headers are added to timing logs.
Existing application logging is unchanged; no external analytics is added.

When backend diagnostics are enabled, API logs include the generated server
trace ID and handler time. Client time minus handler time is **not** pure network
latency: it also includes authentication, upload, decoding and other overhead.
Use these measurements alongside backend stage timings before selecting a
faster/cost-efficient model; prompts, model selection, Send and Stop are unchanged.

### Teacher mock tests

The teacher Mock Tests tab separates draft creation, question editing, and
scheduling. Creating or selecting a test opens its question editor; **View
tests & assign** returns to the selected test, where **Schedule & assign**
reveals the start-time and strict-exam controls. Teachers choose only Starts At;
the end is calculated from the saved test duration (30 minutes by default) and
shown before assigning. Existing assigned windows are unchanged. Drafts remain
invisible to students until assigned. Rebuild the app to use the start-only form;
the existing assignment API contract is unchanged.

Teachers can enable Strict exam before assigning a scheduled mock test. Their
assigned-test Exam monitor shows student statuses and interruption summaries,
with individual Resume and **Resume all** actions available only to the
assigning teacher. Bulk resume affects paused students in that exam only and
never changes the deadline. The monitor and incidents disappear automatically
at the scheduled end, even offline; saved results and sessions are retained.
Updates are polled every five seconds and support both themes.

Exam client IDs use a literal random bound, not `1 << 32`: Dart's JavaScript
bitwise shift makes that expression zero and prevents the student API service
from initializing. Verify browser startup and ID stability with
`flutter test --no-pub --platform chrome test/student_api_service_test.dart`.

Students confirm the rules before starting. Moving the app out of the active
foreground (including system interruptions) or attempting Back pauses only
that student's answers. Failed connection/save checks lock input while
retrying; a server heartbeat gap longer than 25 seconds also requires teacher
review. Returning/reopening does not lift a persisted pause. The timer never
stops, and the original schedule is never extended. At schedule end only
server-saved answers are finalized, whether active or paused.

AI Tutor and Quick Sam show an exam restriction during the scheduled strict
window, even before starting, until submission or schedule end. Ongoing Sam
sessions, voice playback and microphone capture are stopped when access locks.
Backend guards
also block tutor/voice/game assistance endpoints. These features require the
updated backend and additive `20261112_strict_mock_exams.sql` migration.

This is best-effort interruption monitoring, not device kiosk mode or proof of
cheating. Normal apps cannot prevent all app switches, screenshots or external
devices. Network loss, calls and system overlays may also cause pauses; no
camera, screen recording or clipboard surveillance is introduced.
Run `flutter test --no-pub test/strict_exam_test.dart test/quick_sam_bubble_test.dart test/tasks_games_dark_test.dart test/teacher_theme_test.dart`
and `flutter analyze --no-pub`. Native device verification is still required
before a school rollout; this development machine has no Android/Xcode target.

## Teacher AI Assistant

The teacher assistant shares `/chat`, lesson scoping, history and voice contracts
with the website. Authenticated teacher access requires the updated backend;
student-only learning exercises remain restricted to students. Connection and
timeout failures show concise retry guidance instead of raw browser/CORS internals,
and server authorization messages remain visible. This error-display improvement
requires an updated mobile build; the backend access fix also supports existing
installed clients.

Teacher replies use the same `TutorMessage`, Markdown and LaTeX packages as
student Sam, including rendered fractions/equations and regional-language text.
Teacher suggestion chips are hidden, including follow-ups returned by older
backends; student Sam suggestions and learning actions are unchanged.

Run `flutter test --no-pub test/chat_api_service_test.dart test/teacher_chat_formatting_test.dart`.

The student unit tutor's Stop button cancels the current request and unlocks
the input immediately. The backend also cancels model requests when it detects
the disconnect; intermediaries can delay or hide that disconnect.

Full-screen Unit Sam uses one mic like Home Sam: tap to record, then tap again
to transcribe and send immediately, without review or a separate Send button.
During transcription/reply/playback, the mic stops the pending work. Closing Sam
or changing Unit prevents stale recordings from being sent. Explain Back voice
retains its evaluation flow and the main typed chat remains available.
Home Quick Sam keeps its existing voice flow.

The student AI Tutor's attachment button offers Take Photo and Choose from
Gallery. Both add images to the existing preview for review/removal before
Send, with the same six-image limit and unit-scoped chat request.

## Automatically imported curriculum units

The school website's Multi-Unit PDF importer publishes curriculum units, each
with its own PDF and source material for the AI Tutor. Student and teacher unit
selectors receive the names and ordering through
their existing curriculum APIs when refreshed. No mobile API contracts, routes,
conversation IDs or School Admin placeholder change. Deploy the shared backend
and refresh the app's unit views to see newly imported content.

## Student attendance

School Services → Attendance shows a monthly calendar of saved roll calls.
Present and absent dates have a tick or cross; unrecorded dates are not treated
as absences. Month navigation stays within the school period.

School Services → Leaves lets a student select a school-period date, write a
message and request a parent's drawn signature. The signature is not independently
verified. Previous requests are collapsed by date; expand a date to view its
message and signature. Teachers can open the student's attendance row to see current and
upcoming requests. A request defaults an unsaved mark to absent or updates an
existing saved mark; teachers can still correct attendance. Only saved registers
count in attendance totals. Teachers can select and edit past dates within the
school period, but cannot select future dates. Class Records opens on Attendance,
followed by Timetable and Report Cards. Leave notifications disappear after the
day following the absence ends in the school time zone (Asia/Kolkata); request
history remains available. A student can submit only one request per date.
The message editor has Expand/Collapse controls that preserve the draft and
the existing 2,000-character limit. The informational Absence email alerts card
is not shown on the student leave page; backend notification delivery is unchanged.
Scheduled leave emails are eligible at 9:00 AM India time on that day;
today's requests/saved absences are notified shortly after saving. Past-date
corrections do not notify for old days. WhatsApp/SMS notices are not enabled
until the business messaging provider and recipient permissions are ready.
Deploy the shared backend with the additive
`backend/db/migrations/20261203_student_leave_requests.sql` and
`backend/db/migrations/20261204_leave_request_unique_student_date.sql` migrations first.
Absence emails also require
`backend/db/migrations/20261204_absence_email_deliveries.sql` and configured SMTP.
Rebuild/install the app to update the leave page;
notification scheduling runs on the backend, not on the student's phone.
Run `flutter test --no-pub test/attendance_test.dart` for leave/attendance regressions.

Students can also attach one handwritten-request photo using **Take Photo** or
**Choose from Gallery**, preview/enlarge it, replace it or remove it. JPEG, PNG
and WebP are supported; the picker requests resizing and the result must fit
2 MiB. A photo can replace the typed message, but the parent's drawn signature
is still required. Failed submissions retain the draft and attachment.
Student request history and teacher attendance details offer a private,
on-demand fullscreen photo viewer with pinch zoom. Existing automatic absence,
duplicate-date and teacher-correction rules remain unchanged.

Apply `backend/db/migrations/20261204_student_leave_photos.sql` after the leave
migrations and **before deploying the updated backend**, then rebuild/install
the app. Photos are stored separately behind authenticated school/class checks,
not public upload URLs, and are not included in absence emails. iOS includes
camera and photo-library purpose descriptions; verify permission approval,
denial, camera and gallery on physical devices before release.

## Student Homework and Mock Tests

Guided blue outlines indicate suggested actions in sign-in and recovery,
homework, announcements, mock-test creation and grading, attendance, support
reports, parent PIN setup and memory checks.
Optional dates and existing score/feedback and written/photo submission rules
are unchanged. Invalid calendar titles and report-card marks are highlighted and
brought into view. Test navigation never indicates a correct answer; students
can still skip questions and submit after confirmation, or review unanswered
questions first. Highlights and guided scrolling respect reduced-motion
settings.

For student homework, the shared API uses the assignment creation time when no
due date is set on older or partially scheduled assignments. Like the website,
the app marks it overdue and hides an unsubmitted assignment from the normal
list after four 24-hour days; this does not delete it.

The Homework screen has a persistent, raised **Homework / Mock Tests** switch.
Both views keep the selected subject; homework drafts, filters and expanded
instructions/feedback survive switching views. Subject badges on Homework count
pending homework and unfinished mock tests; the Mock Tests tab counts only
tests. Scheduled tests count from assignment until completion or expiry, but
can only be started during their attempt window. Tapping a mock-test phone
notification opens the Mock Tests tab for the relevant subject.
The compact subject heading is separate from individual assignment cards.
Raised, labelled actions distinguish instructions, saved submissions, history,
feedback and the primary Submit button; static titles/statuses are not buttons.
An explicit All filter resets the existing status filters. Light/dark surfaces,
small screens and large text are covered by
`flutter test --no-pub test/homework_layout_test.dart test/tasks_games_dark_test.dart`.
Submission, uploads, the resubmission window, test start/review and strict-exam
controls use their existing services and rules. No backend/schema change.

Unsubmitted assignment cards have a compact raised **Ask Sam** button at the
top right. It returns to Home (including when opened from Services), opens the
existing Sam chat and automatically requests help for that assignment. Calculations
and practical tasks get one guiding clue at a time; theory gets a short concept
story and memory hook, not a ready-to-submit answer. Every follow-up retains the
homework ID until Sam closes. Submitted cards have no help button and strict-exam
access locks disable it. The shared backend verifies ownership/submission,
reads teacher worksheet images and teaches only from available class materials.
Deploy the updated backend and rebuild/install the app for this feature.
Validate with `flutter test --no-pub test/homework_layout_test.dart test/quick_sam_bubble_test.dart test/quick_sam_audio_test.dart`.

Teacher Assigned Homework History thumbnails open the same full-screen viewer
as student subject homework history and saved submissions. Tap any image to
open it, swipe or use the arrows between images, and pinch to zoom. Download
image saves the current photo; Download all saves the attachment group. Native
builds request Photos access and save to the AcademiX album; browser builds
download files (the browser may ask permission for multiple downloads).
Failures and denied photo access are reported explicitly. Relative attachment
paths resolve against the configured backend in both portals.
Run `flutter test --no-pub test/homework_attachments_test.dart` and
`flutter test --no-pub --platform chrome test/homework_attachments_test.dart test/save_attachment_web_test.dart`
for history viewing, navigation, download handling and browser file creation.

Teacher Students > Homework Status includes **View student submission** for
submitted text and photos. Text is selectable; photos use the same zoom,
swipe and download viewer. Assignment/question photos are not mistaken for
student answers. **Autocorrect** suggests a score and corrective feedback;
the teacher reviews/edits them and taps Submit to publish the grade.
Unreadable images and AI failures appear explicitly without saving a grade.
Image-based correction requires the updated backend and a working vision
model; rebuild the app and deploy the backend for these changes to reach phones.
The existing app/backend URL configuration is unchanged.

The assignment form keeps private AI marking guidance in a collapsed
disclosure by default, separately from the instructions students see. Teachers
can expand it to append textbook key points, an expected answer, or
partial-credit rules; Autocorrect uses this guidance,
linked unit titles, and retrieved curriculum text. The subject-aware default
rubric is prefilled and always applied, even when an older assignment has no
saved guidance. When no unit is linked, the backend searches the teacher's
uploaded curriculum for that subject; a unit title alone does not provide
textbook content. The guidance is not included in student-facing homework
responses, and the teacher still reviews and submits the suggested grade.
Backend exam-marking profiles additionally check language spelling, punctuation
and grammar; essential mathematical working; subject facts and reasoning; and
visible diagram labels, structure and scales where relevant. Feedback groups
distinct evidenced errors into concise points, with proportional deductions.
These marking-profile updates need backend deployment only, not an app rebuild.
The teacher Homework tab groups the form into details, optional resources and
schedule, with a separate recent-assignments section and a history shortcut.
For new assignments with both schedule fields blank, the shared backend sets
the start to assignment time and the due time 24 hours later. If only one date
is supplied, it is preserved without filling the other. Existing assignments are
unchanged. Deploy the backend for both teacher clients to use the new default;
rebuild the app to show the scheduling guidance.
After a successful assignment it scrolls to the recent list; expired
assignments remain available in history.
The next-step guide highlights the class, title and suggested optional sections
in turn; teachers can skip optional steps or assign directly. Invalid class,
title or schedule input is shown at the relevant control. The blue highlight
pulses briefly, or stays still when reduced motion or accessible navigation is
enabled.

## Home Sam voice

Opening Home Sam speaks a local greeting and asks what the student wants to
learn, without sending a teaching request or adding the greeting to model history.
Automatic Homework Help goes straight to its existing hint request instead.
While speech is being prepared or played, the mic becomes a Stop button: tapping
it cancels speech and pending audio without recording or muting future replies.
It then returns to the mic for a new voice question. Typed chat remains available.

Sam accepts requests such as "Explain in Telugu" or "Speak in Hindi". Chat
responses include `speechLanguage` and `speechSubject`, which both voice players
pass to the shared TTS endpoint as `targetLanguage` and `subject`. Non-language
subjects retain English written replies and use originally phrased, everyday regional
speech with familiar English technical terms where natural, not literal translation
or a forced English-word quota. This policy applies to every
supported Indian voice language. Speech language is separate from enrolled
subjects and the written tutor's topic checks. Language-subject
playback retains proper vocabulary and quotations. A language-only follow-up
continues the same concept without changing source or homework boundaries;
regional-language subjects can use the subject language, and English subjects
stay in English. Requested-language playback creates a complete native spoken
explanation of the approved teaching, followed by an independent meaning and
hint/refusal safety check. Home Sam prepares it via `/chat/speech-script` before
splitting the native script into audio segments; `speechPrepared: true` prevents
each TTS segment from being regenerated. Talk to Sam also prepares the complete
script once before segmenting it.
Stale preparation is discarded after mute/close/new questions. Preparation and
verification incur two model calls and extra startup delay at regional playback
time; English needs no script generation or verification. Indian-language quality
depends on the configured speech provider and needs real-device checks.

Sam protects only each subject's latest released, active, unsubmitted homework.
Submitted homework is explainable one hour after its latest submission or
resubmission; older or history-only unsubmitted homework
(four days overdue) is explainable even if unsubmitted. The homework submission
and resubmission permissions themselves are unchanged. Non-language voice
explanations use natural English/regional code-switching with familiar technical
terms, rather than forcing every word into the regional language.

Sam's thinking animation ends in a cloud and stays inside the cropped avatar
used by both Home Sam and the unit tutor.
Both use the same palm-inward thinking pose, with slim, folded knuckles under
the chin. All poses share individually tapered fingers, slimmer palms/thumbs,
and softer joint outlines, with blended wrist and knuckle edges.
The side-view palm follows the outer finger joints and blends into their first
bones instead of ending in a separate flat knuckle plate.
Speech uses eased head/brow movement, gentler hand accents, and a one-time
greeting wave. Teeth/tongue disappear when the mouth closes. Speech gestures
start only after audible speech, at most once per phrase and five seconds
apart. Neutral explanatory poses replace random pointing/large poses; hands
rest after each gesture instead of switching mid-sentence. Silence cannot
trigger a new gesture, and speech ending immediately starts a smooth return
to rest. Listening/thinking and explicit celebration retain their poses;
audio and chat flows are unchanged.
Measured WAV audio still drives the lips directly, including genuine silence.
For unmeasured audio, including streamed MP3, the lips use continuous fallback
syllables only while speaking, without the artificial phrase pauses used to
pace gestures. Gesture timing is unchanged.

The top-right Home Sam speed menu offers 1x and 2x. It updates current
and subsequent playback without regenerating the voice, and is retained when
Sam is closed/reopened within the app session. Lesson AI Tutor speed is unchanged.
After a chat reply arrives, a short opening segment (at most 160 characters)
is synthesized first; subsequent segments are prefetched one at a time and
played sequentially. Mute, close, new questions, microphone use and exam
restrictions invalidate pending speech to prevent stale or overlapping audio.
Voice errors leave the text reply visible and show feedback. Startup still
depends on the voice service/network; this does not stream partially generated chat.
Run `flutter test --no-pub test/quick_sam_audio_test.dart test/quick_sam_bubble_test.dart`
for speed controls, short-segment startup, ordered playback and cancellation.
Native playback/audio quality still needs a device check.

Unit Sam now starts with the same short opening segment, then prefetches one
combined remainder. Short replies use one TTS request; longer replies use at most
two, with sequential playback and caption progress across both. Stop cancels
regional preparation and unused synthesis in both Sam experiences. Regional
scripts still undergo complete meaning/hint-safety verification before any audio.
English keeps its 2,200-character voice limit; overlong regional Unit scripts
are rejected without truncation. Models, prompts, voices and speed controls
are unchanged by this startup pipeline. Unit Sam now uses the two-tap mic flow
described above. No extra chat-model calls are
added, though a longer Unit reply can incur a small additional TTS request overhead.
Deploy the backend voice changes before rebuilding the app. Controlled tests prove
early playback and cancellation, not a production latency improvement; verify
startup and segment-boundary audio quality on devices after rollout.
Run `flutter test --no-pub test/talk_to_sam_audio_test.dart test/quick_sam_audio_test.dart`.

Home Sam and lesson AI Tutor finalize streamed WAV container lengths before
playback and supply the audio MIME type to the native player. This avoids
phone decoder failures from unknown RIFF/data sizes and format detection;
older MP3 replies remain supported. Tutor playback errors are shown explicitly,
and completion/cancellation releases voice listeners without a fixed 30-second
cutoff.
Run `flutter test --no-pub test/sam_audio_source_test.dart test/talk_to_sam_audio_test.dart test/quick_sam_audio_test.dart`
for WAV compatibility, both playback paths, errors and cancellation.

### Streamed Sam voice (Android)

On Android, Home Quick Sam and AI Tutor Sam play each spoken part while it is
still downloading from the authenticated `/chat/tts-stream` MP3 endpoint
(same model, voice, style and speed as `/chat/tts-audio`). `audioplayers`
cannot send the bearer token or a POST body, so
`lib/services/sam_voice_stream_server_io.dart` relays the bytes to the player
from `127.0.0.1` on a random 256-bit path that stops working when the part is
stopped or finished. `res/xml/network_security_config.xml` permits cleartext
only for `127.0.0.1`; all other traffic keeps Android's HTTPS-only default.
The next part keeps downloading while the current one plays. Speech still
starts only after the full reply is approved, and regional speech is still
verified first.

Android's `MediaPlayer` reads HTTP sources in 64 KB blocks, so playback starts
after roughly 64–140 KB (3–7 s of speech) has arrived. Longer parts gain the
most; very short parts finish downloading at about the same time. If streaming
fails before any audio arrives, Sam falls back to the previous whole-clip WAV
request; if the player rejects the stream, it plays the downloaded MP3 bytes.
Stop never triggers either retry. A stream that breaks mid-playback shows the
usual voice error.

Streamed MP3 cannot be analysed for loudness, so those parts use the avatar's
procedural lip-sync, as the server-prepared opening clip already did. iOS
(AVPlayer needs the total length before starting) and Flutter web keep the
whole-clip path. Run `flutter test --no-pub test/sam_voice_stream_test.dart test/talk_to_sam_audio_test.dart`.

## Student Home design

The student Home screen uses a navy/indigo school banner, a readable streak
summary with milestone badges, and compact illustrated Academics tiles with
clear labels and screen-reader hints. The nine destinations, profile, announcements, coin balance,
Quick Sam and bottom navigation retain their existing behavior. Tiles adapt to
narrow screens and larger system text; Home surfaces follow the selected theme.
The school banner is a compact logo/name row, followed by a compact streak
summary and Academics. Expand the streak arrow for milestone badges, freeze
details and personal best. Raised illustrated icon tiles use tighter spacing.
At least 70% of Academics is visible on a 390 × 844 phone at default text size,
including space for bottom navigation and safe areas. Smaller screens and larger
accessibility text remain scrollable rather than shrinking their text.
This layout update is student-mobile-only; web and teacher layouts are unchanged.
Existing bundled artwork is reused; no new dependencies or assets.

Run `flutter test --no-pub test/student_home_test.dart test/student_nav_shell_test.dart`
for phone/tablet layout, larger-text, streak-state and navigation checks.

## Student Services design

Student Services uses the same shared `StudentShortcutTile` as Home: raised
illustrated icons, compact gradient cards, tactile presses and theme-aware colors.
All eight services are retained; demo previews and Technical Query navigation
are unchanged. Grids switch to two columns for narrow screens or larger text.
Run `flutter test --no-pub test/student_services_layout_test.dart test/student_support_screen_test.dart`
for responsive layouts, preview selection/closing and support navigation.

## Student dark theme

Student surfaces and foregrounds resolve through `AppColors.of(context)`, which
depends on the inherited Material theme. This also updates already-mounted
constant widgets when Settings changes the theme, without resetting navigation
or screen state. Prefer this contextual palette in widgets over the legacy
global `AppColors.isDark` getters. Use its brighter accent for foregrounds on
dark panels, not as a replacement for brand button fills.

Home/profile, Services, bottom navigation, Orchard/detail/retention, Progress and
charts, Homework, Games, Calendar, Library, Rewards, announcements, support and
parental controls follow the selected theme. AI Tutor/Quick Sam retain their
intentional dark design; the decorative report-card paper retains explicit
contrasting ink while its surrounding page follows the theme.

`flutter test --no-pub test/student_dark_theme_test.dart` checks live theme
changes without remounting, dark text contrast (at least 4.5:1), saved-preference
precedence and Calendar readability at larger text sizes. Page-specific theme
regressions are covered by `orchard_dark_theme_test.dart`,
`progress_dark_theme_test.dart` and `tasks_games_dark_test.dart`.

## Independent teacher theme

The teacher's three-dot menu has a compact Dark theme switch above Logout.
Teacher and student theme selections are independent; switching roles no longer
copies the previous portal's appearance, and the login screen stays light.
Both selections are saved separately in device secure storage and restored
before the portal opens, including after removing the app from background apps
or restarting the phone. Logout does not erase these device preferences.
Fresh installations default to light. Student backend settings initialize the
theme only when no device choice exists; older backend values cannot override
a locally saved choice. Student settings still synchronize to the backend,
but a failed sync does not undo the device save. Failed local reads offer Retry;
failed writes are reported in the settings/menu rather than silently ignored.
Teacher panels and the floating bottom bar update in place without resetting
the current tab or form state. Dark navigation uses the same surface, muted
icons and highlighted accent as the student bar.

The shared scheduling time wheel (homework, tests and announcements) uses the
active theme for its sheet, wheel text and Cancel/Done controls. Run
`flutter test --no-pub test/cupertino_time_picker_sheet_test.dart` for light/dark
contrast, large text, confirming a time and cancelling without a change.

The student Home bell counts unread class and school announcements. Opening
Announcements marks the displayed items as read on that device for that
student account. Edits update the existing announcement without counting as
new; the app checks for new announcements while in the foreground.

Mock-test action buttons, manual grading fields and report-card entry panels
use theme-aware surfaces and contrasting text, including live theme switches
without losing drafts. Subject-coloured report-card controls use deeper shades
in dark mode; the AI Assistant keeps its intentional dark palette and released
report cards keep their contrasting paper-and-ink design.
`flutter test --no-pub test/teacher_contrast_test.dart` checks action contrast
(at least 4.5:1), light/dark switches, grading and saving report-card marks.

Run `flutter test --no-pub test/theme_persistence_test.dart test/teacher_theme_test.dart test/student_dark_theme_test.dart test/role_router_test.dart test/widget_test.dart`
for cold-restart persistence, rapid toggles, storage failures, offline sync,
role isolation, menu switching, navigation colours, retained state and logout.

The top-left teacher profile chip opens a read-only account card on every tab,
with a male/female teacher avatar (neutral when unspecified), name, school,
subject, login ID and registered teaching classes. Classes come from
`GET /teacher/profile`'s `grades`, not the roster or currently selected class.
That endpoint now also returns `gender` and `loginId`; deploy the backend update
alongside the mobile change. Missing fields are labelled unavailable and profile
errors have an explicit Retry action.
Run `flutter test --no-pub test/teacher_profile_chip_test.dart test/teacher_theme_test.dart`
for avatar/data display, both themes, large text, narrow screens and menu isolation.

## Compact mobile panels

Student and teacher support use one workspace: report/technician actions, a
collapsed **Your requests** list, and the active conversation or report form.
The initial chat uses a short welcome and a horizontal suggestion strip so
Message and Send are visible without scrolling on 320/390px-wide, 740px-high
phones at default text size. Full role-specific guidance remains available under
**About support & privacy**. Request-list errors remain visible when collapsed;
polling, pagination, retries, request selection and report/reply handling are
unchanged. Pull down to refresh requests/replies.

Shared cards, Services, Games, Orchard and teacher Home use tighter padding and
gaps; teacher Home shows the selected class in the dropdown rather than a second
duplicate badge. Charts, artwork, form fields and text scaling retain their
usable dimensions; larger accessibility text remains scrollable.

Run `flutter test --no-pub test/student_support_screen_test.dart` for measured
first-screen visibility, expandable content, 1.5x/2x text and both support roles.

Calendar day cells reserve a separate row below the date for event dots, including
on unmarked days so numbers stay aligned. Rows grow with accessibility text
instead of letting markers overlap dates. Run
`flutter test --no-pub test/student_calendar_layout_test.dart` for small-phone,
light/dark and selected-date marker placement through 2x text size.

## School-controlled learning calendar

School graph dates are read from the backend's shared learning-score response;
mobile never offers editing controls. The school's inclusive start/end dates
apply to overall and subject daily/monthly charts, while scores remain
cumulative and the current headline remains unchanged. Open student and teacher
Progress screens refresh every minute to pick up calendar changes. The default
timeline is retained until a school saves its calendar on the website.

## Exam results in Progress

Student Progress opens to **Score** with Learning Power, a larger trend chart,
an expandable score breakdown, strengths and next steps. **Subjects** shows
individual subject cards; **Exam Results** opens the **Exam Results Journey**.
Teachers use the same three report tabs after selecting a student by name or
class. **Change student** reopens the picker. Teacher **Exam Results** also
includes released report cards and pending marks. The separate teacher
**Students** screen groups the roster, homework grading and subject snapshot
into three views. Both student pickers show the class filter above name search.
**Teacher** opens to Announcements; Homework and Mock Tests have separate tabs.
All three use the same active class, and switching tabs keeps unfinished drafts.

The exam panel reads the same
released report cards as web, compares all exams on a 0–100% scale, and lets the
viewer filter by subject and tap an exam for its original marks. New released
cards are checked every minute while the panel is open. Pull to refresh updates
the current view; the app bar refresh updates both sources. Exam results are
separate from Learning Power; missing
subjects are gaps, and one exam does not imply a trend.

Run `flutter test --no-pub test/exam_results_journey_test.dart test/subject_progress_test.dart`
for normalization, trend, zero-mark and phone-layout coverage.

## Internal testing / TestFlight release preparation

Both platforms use the owner-confirmed permanent identifier `now.academix.app`
and display name **AcademiX**. Verify availability/register it in both developer
accounts before the first upload; changing it after publication creates a
different app. iOS test targets use `now.academix.app.RunnerTests`.
The version is `1.0.0+1`; increment the build number for each subsequent upload.

### Android signing

Copy [android/key.properties.example](android/key.properties.example) to private
`android/key.properties` and fill all four fields using your existing upload
keystore. Relative `storeFile` paths resolve from `mobile/android/`; absolute
paths work too. Use forward slashes and Java `.properties` escaping for special
characters. Keep the keystore outside Git, back it up securely, and never send
passwords through chat. Signing properties, JKS/keystore and Apple signing files
are gitignored. If a key has ever been committed, ignoring it does not remove
history or replace the need for rotation/recovery.

Release builds **fail** when upload signing is missing; there is no debug-key
fallback. Debug builds remain available for local testing.

Use the checked-in Gradle wrapper for Android builds. Android Gradle Plugin
9.1.1 uses Gradle 9.3.1 and satisfies the AndroidX Core 1.19.0 requirement.

```bash
flutter analyze
flutter test
flutter build appbundle --release --dart-define=API_BASE_URL=https://academix.now
```

Upload the signed `build/app/outputs/bundle/release/app-release.aab` to Google
Play **Internal testing**, not production. Do not upload a debug APK. Enable Play
App Signing and preserve the upload key. Resolve SDK/license requirements shown
by `flutter doctor -v`; the operator must review/accept Android licenses.

### Apple signing

The iOS project uses Swift Package Manager for its current native plugins,
including Firebase. Open `ios/Runner.xcworkspace` in full supported Xcode and let
package resolution finish. CocoaPods is needed only if a plugin requires the
legacy integration; a generic CocoaPods warning from `flutter doctor` does not
by itself mean this Swift Package Manager build cannot compile.

First validate compilation without Apple signing or uploading:

```bash
flutter build ios --release --no-codesign --no-pub --dart-define=API_BASE_URL=https://academix.now
```

This produces an **unsigned** device app, not an installable TestFlight release.
For local startup testing, select a concrete simulator from `flutter devices`
and run `flutter run -d <device-id> --dart-define=API_BASE_URL=https://academix.now`.
Simulator startup does not replace real-iPhone testing of microphone/camera
permissions, secure session restoration, notifications, attachments or Sam audio.
Keep enough free disk space for simulator data and Xcode's generated build cache.

Before archiving, confirm Runner's intended minimum iOS version, Apple developer
team, registered Bundle ID and distribution provisioning. An existing team
setting or development certificate does not establish App Store distribution
readiness. Do not invent signing identities or commit private signing material.
Automatic archive signing may request an iOS App Development provisioning
profile. If Xcode reports that the team has no registered devices, connect and
register an authorized test iPhone/iPad through Xcode, or configure an App Store
distribution signing profile explicitly. TestFlight itself does not require
registering testers' device IDs. Do not revoke existing certificates to resolve
a missing profile.

Once signing is configured:

```bash
flutter build ipa --release --dart-define=API_BASE_URL=https://academix.now
```

For a manual distribution archive, set `APPLE_TEAM_ID` to the paid developer
team and `APP_STORE_PROFILE` to the installed App Store profile's name. Configure
Flutter first, then scope the provisioning profile to application bundles:

```bash
flutter build ios --release --config-only --no-codesign --no-pub \
  --build-name=1.0.0 --build-number=1 \
  --dart-define=API_BASE_URL=https://academix.now
xcodebuild -workspace ios/Runner.xcworkspace -scheme Runner \
  -configuration Release -destination 'generic/platform=iOS' \
  -archivePath build/ios/archive/Runner.xcarchive archive \
  CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM="$APPLE_TEAM_ID" \
  'CODE_SIGN_IDENTITY=Apple Distribution' \
  'PROVISIONING_PROFILE_SPECIFIER=$(ACADEMIX_PROFILE_$(WRAPPER_EXTENSION))' \
  "ACADEMIX_PROFILE_app=$APP_STORE_PROFILE"
```

Choose unused version/build numbers before each upload. Do not pass an
unconditional `PROVISIONING_PROFILE_SPECIFIER` to the workspace: Swift Package
Manager resource bundles cannot use an app provisioning profile. Export the
archive with Xcode Organizer or `xcodebuild -exportArchive`, using
`method=app-store-connect`, `destination=export` and the matching manual signing
profile. Local export does not upload the build or make it installable directly
on a test device. A valid certificate/private-key pair must be present in the
login keychain, and any macOS signing-access prompt must be approved locally.

Upload the signed archive through Xcode Organizer/Transporter to App Store
Connect and start **TestFlight** testing. Native iOS compilation/signing cannot
be verified with Command Line Tools alone.

For push notifications, retain the canonical `Runner/GoogleService-Info.plist`
for `now.academix.app`, enable the registered app's push capability and configure
its APNs authentication key in Firebase. Do not infer APNs delivery from a
successful build or from Android FCM delivery. Verify foreground/background
delivery and notification taps on a real iPhone.

Home Sam and AI Tutor share the Flutter UI and animation on both platforms.
Android's localhost MP3 streaming relay is intentionally Android-only; iOS uses
the existing whole-clip playback path. Verify iPhone playback and Stop before
claiming the same streaming latency as Android.

In App Store Connect, verify the app record and unused version/build number,
agreements, export compliance, App Privacy, age rating, privacy/support URLs and
reviewer access before submitting. Review the bundled SDK privacy manifests in
the archive; their presence does not complete the app's privacy disclosures.
Account-deletion and school-record retention decisions below still require
owner approval. External TestFlight testing may require Apple's beta review;
neither an unsigned build nor a local archive establishes approval.

### Branding, permissions and verification

The approved AcademiX logo has a turquoise A with flat, sweeping book curves and
a midnight-navy wordmark on white. `assets/branding/logo.png` is the complete
approved artwork; the generator copies it byte-for-byte to the website's
`public/logo.png` and extracts its emblem for compact UI and launcher icons.
Android density icons, iOS and macOS asset-catalog sizes, the Windows icon,
`assets/branding/store_icon.png` (512px Play listing source), website favicons,
touch/PWA icons and Flutter-web icons are generated together on macOS:

```bash
swift tool/build_launcher_icons.swift
flutter test test/role_router_test.dart test/release_configuration_test.dart test/widget_test.dart
```

Android 8+ uses a white adaptive background and a separate transparent emblem
layer so launchers do not shrink the mark inside a second round bubble. The
emblem fills about 84% of the visible circle along its widest dimension while
remaining inside Android's 66dp safe circle. Both adaptive and older Android
launcher emblems are 10% larger than the previous sizing. Run
`swift tool/build_launcher_icons.swift --android-only` to regenerate just Android
icons without touching other platforms. The master logo, iOS and website sizing
remain unchanged.
The script uses the approved artwork's fixed emblem crop and validates its master
dimensions; update the crop and review icons after any logo replacement.
iOS icons have no alpha channel, and maskable browser icons have
extra safe-zone padding. Rebuild/relaunch the app after replacing bundled assets;
deploy the website assets to update the live site. Android Internet/microphone
permissions are in the main manifest so release builds don't depend on debug
permissions. iOS has explicit microphone/camera/photo-library purpose strings.
These declarations do not replace runtime consent or testing permission denial.

Production builds must use the live HTTPS API above. A developer's
`web/.env.local` may target localhost and is **not** a production mobile endpoint.
Never bundle backend `.env`, database passwords, service-role keys or an upload
keystore. Application-ID changes mean old development installs may coexist as a
separate app; sign in afresh and expect runtime permissions to be requested again.

### Remaining launch gates (not completed by configuration changes)

- Provide the existing private upload keystore for a signed AAB; configure Apple
  developer signing and full Xcode for the IPA.
- Publish owner-reviewed privacy/support pages; accurately complete Play Data
  safety and Apple App Privacy for student records, photos, microphone/audio,
  AI services and every relevant SDK. No placeholder policy URL is shipped.
- Decide and implement the required account-deletion/request flow for
  school-provisioned accounts, including retention obligations and the
  public deletion-request page where required. Logging out is not deletion;
  do not delete school records without an approved retention/scope decision.
- Verify children's/education requirements and AI-content reporting/safety,
  including required disclosure/consent before third-party personal-data sharing.
  Camera/microphone OS permission alone is not consent for all processing.
- Test student/teacher workflows, offline/error paths and denied permissions on
  real Android/iPhone devices. Provide reviewer accounts with synthetic data.
- Confirm production backend security fixes are deployed and both mobile roles
  work against that backend. Store acceptance is not established by a debug build.

Initial preparation validation: Android debug APK builds with the correct ID,
label and merged Internet/microphone permissions; release AAB intentionally
stops on missing signing. Flutter analysis passes. The full suite currently
includes nine existing failures in `test/natural_tree_art_test.dart` caused by
casting `ResizeImage` to `AssetImage`; they are not changed by release setup and
must be resolved before treating the full regression suite as green.

## Student push notifications

Students turn reminders on from **More › Notifications**. The More tab is the
single home for student preferences: a Dark mode switch, Notifications,
Parental Lock and Logout. The screen shows:

- the phone's permission status;
- a lock-screen-style preview of today's personalised 6:30 PM plan, test reminder and 9:00 PM recap;
- toggles for each reminder type;
- a button to send a test notification.

Logging in registers the phone. Logging out removes the token, so the next
student on a shared phone never gets the previous student's reminders. Tapping
a notification opens Homework, the test's subject, AI Tutor, Announcements or
Progress.

Firebase setup:

1. Create a Firebase project.
2. Add the Android app `now.academix.app` and put `google-services.json` in `android/app/`. The Google Services plugin only applies when that file exists, so builds without it still succeed and push stays off.
3. Add the iOS app and put `GoogleService-Info.plist` in `ios/Runner/` (add it to the Runner target in Xcode).
4. In Xcode, enable the **Push Notifications** capability and the **Background Modes › Remote notifications** capability, and upload an APNs auth key in Firebase › Cloud Messaging. The iOS minimum is 15.0, as the Firebase SDK requires.
5. Configure the backend's Firebase service account (see `backend/README.md`).

Push is a no-op on Flutter web.

## Student navigation icon

Services uses an outlined grid when inactive and a filled rounded grid when
selected, matching Home's outline/filled treatment. Both use the same selected
accent, soft circular highlight and compact sizing in light and dark themes.
Run `flutter test --no-pub test/student_nav_shell_test.dart` to verify selection,
navigation and compact sizing in both themes.

## Homework layouts

Homework feedback and history actions wrap on narrow screens instead of forcing
buttons beyond the card edge. Subject mock-test headings wrap too. Layout
regressions cover 320/390/600px widths and text scaling up to 2x.

## Games layouts

Game hub cards and flashcard subject tabs size to their content. Gameplay titles
wrap while keeping Exit visible. Long flashcard questions and answers scroll
inside the flip card, with the reveal hint and Ask AI button kept separate from
the scrolling text. Regression tests cover narrow screens and larger text sizes.

## Learning progress

The app displays `GET /progress/learning-score` histories without recalculating
scores locally. Understanding, tree growth, tests/mock tests, practice and
homework all contribute to subject progress, including the daily/monthly graphs.
The subject breakdown includes homework. The shared backend must be deployed
for the updated calculation to appear in both mobile and web.

## Orchard mastery artwork

Oak trees use `assets/orchard/oak/fully_grown.png` and `acorns_1.png` through
`acorns_9.png`. Each Golden Fruit chapter (all sequential milestones, retention
reviews and at least 90% roots) earns one acorn. Merely completing a lesson or
repeating an activity does not earn extra acorns for the same chapter.
The first mastered chapter displays a grown oak; before mastery the existing
early growth artwork is retained, with the empty grown oak at the retention stages.

Above nine mastered lessons, the nine-acorn image is retained and one additional
`acorn.png` is placed in the upper canopy per mastered chapter. This transparent
sprite was isolated from the provided `acorns_1.png`; no AI-generated art is used.
The numeric mastery label remains exact even when a large curriculum makes fruits small.
Counts use current-class uploaded chapters only and are not capped at nine.

Natural themes use apples for Science (`crystal`), cherry rewards for English
(`cherry_blossom`), oranges for Social Studies (`banyan`), pears for Computer
(`digital`), and mangoes for Hindi (`mango`). Existing catalog identifiers stay
unchanged, including dynamic-subject aliases. Each cherry reward is drawn as a
pair of cherries but represents one mastered lesson, not two.

Four additional themes (lemon, peach, plum and strawberry) supply automatic
school-wide assignments for new subjects. The backend returns the assigned
`treeType`; neither client guesses from the subject name. It fills unused designs
before reusing the ten-theme pool. Persisted mappings keep each subject's design
stable and never combine different subjects' learning progress.
Strawberry uses the `strawberry` tree key and `assets/orchard/strawberry/` folder.
Older stored `coconut` assignments are normalized to strawberry by the backend
and supported as a client alias. Existing assignments and growth remain intact;
this replacement requires no additional migration.

Each theme has a newly designed seed, sprout and young plant on a transparent
2048 x 2048 canvas. Growing, mature and fully-grown PNGs reuse the supplied oak
art byte-for-byte. `mastery_fruit.png` is overlaid at the nine measured oak positions,
then the same upper-canopy layout as oak above nine. No new full-tree PNG is
needed for each chapter count. Web assets are identical to mobile assets.

`tool/build_orchard_art.py` builds the natural PNGs from the reviewed five-column,
four-row generated asset sheet (1254 x 1254), using Pillow, and mirrors assets to
`web/public/assets/orchard/`. The source is retained at
`tool/artwork/natural-fruit-sheet.png`; `--sheet /path/to/the/sheet.png` can replace it.
The four-column extension source is `tool/artwork/extra-fruit-sheet.png`;
`--extra-sheet /path/to/the/extra-sheet.png` can replace it. Both sources are
bundled for regeneration. Install Pillow before running the script.
`tool/artwork/strawberry-sheet.png` overrides the former coconut column.
Use `--strawberry-sheet /path/to/sheet.png --strawberry-only` to regenerate only
that theme and mirror it to web. The reviewed strawberry source is 1254 x 1254
with one column of seed, sprout, young plant and fruit.
The generated sheet provides natural seeds, seedlings and fruits; oak originals
are not edited.

Deploy the backend that exposes `masteredChapters` in both Orchard endpoints
before deploying the updated clients. The mastery count itself needs no schema
change, but stable school assignments require applying
`backend/db/migrations/20261112_orchard_school_tree_assignments.sql` before
deploying the updated backend. See [backend setup](../backend/README.md).
Older backends never infer mastery from completion: natural trees display no
mastery fruits without the count, while oak keeps its previous stage art.
Learning stages and rewards remain unchanged. Stop and relaunch Flutter after
adding or replacing these bundled PNGs.

Orchard detail stat cards use content-sized, equal-height pairs rather than a
fixed grid aspect ratio, so wrapped labels and larger accessibility text fit.

## Getting Started

This project is a starting point for a Flutter application.

A few resources to get you started if this is your first Flutter project:

- [Learn Flutter](https://docs.flutter.dev/get-started/learn-flutter)
- [Write your first Flutter app](https://docs.flutter.dev/get-started/codelab)
- [Flutter learning resources](https://docs.flutter.dev/reference/learning-resources)

For help getting started with Flutter development, view the
[online documentation](https://docs.flutter.dev/), which offers tutorials,
samples, guidance on mobile development, and a full API reference.
