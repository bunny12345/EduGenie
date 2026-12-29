# Getting Started with Create React App

This project was bootstrapped with [Create React App](https://github.com/facebook/create-react-app).

## Student class leaderboard

Report Card includes a Leaderboard tab showing the latest fully completed class
exam. The server ranks class totals (equal totals share a rank); the response
includes classmates' names and positions, but never their marks or percentages.
Only the signed-in student's percentage is shown. If a newer exam is incomplete,
the last complete leaderboard remains visible with a notice. Results refresh
while the page is open. Backend and web deployment are both required.

## Student page navigation performance

Student pages retain successful read responses inside the current dashboard:
Home/profile, homework/tests, calendar, library, rewards/settings, Orchard/tree
detail, Learning Report, Games, report cards, attendance, leave, timetable,
support request lists and curriculum/game unit pickers. Revisits show the
snapshot while refreshing quietly; pending preloads are shared with pages.
Mutations request fresh data, and an older read cannot overwrite a newer forced
refresh. Failed refreshes keep successful snapshots and show the page error.

About 1.5 s after login, two background workers preload missing page reads.
Failures are logged and retried on opening the page; logout/account changes
discard the dashboard cache and stop queued work. Nothing is saved to browser
storage. Chat/audio, permissions, test starts, generated game rounds, check-ins,
celebrations and other actions are never triggered by preloading.

The backend batches Orchard tree initialization/mastery reads and reads only
message activity metadata for Learning Report calculations. Deploy backend and
web updates together for these query improvements; first visits still depend on
network/server latency. Mobile has bounded in-memory retention documented in
[`mobile/README.md`](../mobile/README.md#navigation-performance).

Run `CI=true npm test -- --watchAll=false --runInBand src/studentPageCache.test.jsx src/components/StudentDashboard.performance.test.jsx src/components/StudentOrchard.test.jsx src/components/StudentProgress.test.jsx src/components/StudentGames.test.jsx`.

## Guided AI Tutor selection

On entry without a preselected unit, AI Tutor opens the student's registered
subjects. Choosing a subject opens its available units, including when that
list arrives asynchronously. A unit is never selected automatically. Empty
lists and failures stay explicit; existing unit/deep-link entry points retain
their selection without opening a menu over the conversation. The pickers
support keyboard selection, Escape and outside-click dismissal. Chat, voice,
lesson scoping and navigation contracts are unchanged.

## Teacher homework schedule

When both schedule fields are blank, the backend starts a new homework
assignment at assignment time and sets the due time 24 hours later. A partially
specified schedule is unchanged, as are existing assignments. Deploy the
backend for both teacher clients to use this default and the website for the
updated guidance and confirmation.

## Teacher mock-test schedule

Teachers choose only Starts At when assigning a mock test. The end is calculated
from the test's saved duration (30 minutes by default) and shown read-only before
assignment. Editing a draft's duration updates this calculation. Existing assigned
windows, student timers and strict-exam controls are unchanged. Deploy the website
to use the start-only form; the existing assignment API contract is unchanged.

## AcademiX branding

`public/logo.png` is the approved turquoise A-and-book artwork with a midnight-navy
AcademiX wordmark on white. It is byte-identical to the Flutter master at
`mobile/assets/branding/logo.png`. Compact portal icons use the matching
emblem-only `public/logo512.png` to stay legible on dark sidebars.

After replacing the master, run `swift tool/build_launcher_icons.swift` from
`mobile/` on macOS. This updates both clients' logo/icon assets, including
correctly sized web manifest icons, favicon PNG/ICO and the 180px Apple touch icon.
Small icons use only the emblem so the wordmark does not become unreadable.
Deploy the generated public assets together; the source replacement alone does
not update the production website.

## School registration contact verification

Manual Teacher Registration and Manual Student Registration accept either a
verified mobile number **or a verified email address**. A valid mobile number
must still be entered even when email is verified. Teacher email remains required;
student email is optional if SMS is used.

In Manual Teacher Registration, type in the **Subject** field to see suggested
spellings for common subjects. You can still enter a school-specific subject.

For SMS, India (+91) is the default; choose another country when needed. Enter
the national number, select **Send SMS code**, enter the six-digit code, then
select **Verify number**. Alternatively, enter an email, select **Send email code**,
enter its six-digit code, then select **Verify email**. Either verification unlocks
registration. Changing one contact clears only its verification, not the other.
Codes expire after ten minutes; resend is available after 60 seconds.
Verification itself lasts ten minutes and is one-use;
after a failed or uncertain registration request, verify again before retrying.
Students must also have a valid date of birth; their email remains optional.
Use a parent/guardian contact for students where appropriate.

Deploy both backend verification migrations and configure Twilio Verify (SMS)
and/or the existing SMTP service (email) as described in
[`backend/README.md`](../backend/README.md#mobile-or-email-verification-for-manual-school-registration)
before deploying this website. There is no test-code bypass for an unconfigured
channel; the other configured channel remains usable. Existing login and invite
registration are unchanged.
Run `CI=true npm test -- --watchAll=false --runInBand src/components/SchoolDashboard.test.jsx`.

### School mobile verification and account editing

Manual Teacher Registration includes an optional **Date of Birth** field.
The saved date is prefilled in **Edit teacher**, where it can be updated.
Future or invalid dates are rejected; leaving it blank during registration
preserves the existing registration behavior.

The private owner **Register a school** form requires both a verified mobile
number and school email. Select a country (India is the default), verify the
mobile by SMS, then send and enter the school email code to create the account.
Changing the number invalidates its verification. The existing owner MFA session
remains separate from the created school's login. Both existing backend SMTP
and Twilio settings must be configured.

In the school portal, use **Edit teacher** or **Edit student** to update mobile,
email, gender and date of birth alongside the existing fields. Each changed
contact must be verified separately before Save; changing one contact does not
clear verification of the other. Unchanged contacts do not require OTP, and
legacy accounts can still edit other details without filling absent contacts.
Dates must be valid and not in the future. Existing contacts cannot be removed.
Save errors are displayed and failed/uncertain saves require fresh verification
for changed contacts.

Before deploying, also apply the approved
`backend/db/migrations/20261117_school_phone_and_profile_fields.sql` migration
described in the backend README. This code does not run production migrations.
Verify both flows with
`CI=true npm test -- --watchAll=false --runInBand src/components/OwnerPortal.test.jsx src/components/SchoolDashboard.test.jsx src/ownerApi.test.js`.

## Circle-angle Mastery Path pilot

When the backend identifies an explicitly worded same-arc circle-angle theorem
in a Maths teaching step, the website offers a separate animated 100° example
with play, pause, replay and manual steps. It does not reconstruct uploaded
diagrams or solve the student's question. The conservative text match can miss
other valid wordings, and locked homework hides the example. Existing progress
and other visuals are unchanged. This needs the updated backend and website.

## Unit roadmap in Mastery Path

The web Mastery Path builds one house per concept from the Unit's saved plan, then shows the existing challenge, any next-day review, and the Orchard finish. The current stop opens automatically. Inside a house, students can go back to the lesson, review passed checks and any retained feedback, and return to the current check without losing work. Passed checks are read-only; future checks stay locked. The finish tree shows fruit once the server confirms the existing Orchard growth credit; it does not award a separate fruit item.

## Question banks in Mastery Path

In the owner portal's **Curriculum Upload**, choose **Question bank PDF (whole
subject or one Unit)** to attach a PDF to a subject and class (for a syllabus or
a registered school). Choose **Whole subject** to make its questions available
to matching Units, or choose **This Unit only** to keep a bank limited to one
selected Unit; each Unit also has an **Add question bank for this Unit** button.
After a textbook is published, the page offers a whole-subject bank. Each bank
lists its scope, status and question count, and can be removed after
confirmation. Subjects or Units without a bank are unchanged. Uploads use the
existing binary PDF stream (`/auth/owner/curriculum/question-bank`).
Scanned question-bank pages are read automatically, but can take longer to
process. Review the resulting questions, formulas and diagram descriptions:
automated transcription can make mistakes, and original diagrams are not shown.
Questions that depend on an image or illegible details may be omitted.

Choose **Multi-Unit question-bank PDF** to upload one file for the selected
subject and class. Review the proposed matches, source page ranges and excluded
pages, then publish a separate PDF-backed question bank for each matched Unit
already in that library. Chapters are found from the contents page and chapter
openers (including scanned pages), and matched to Units by topic even when an
older edition uses a slightly different title. Each chapter runs until the next
chapter starts, so its answers stay with it; chapters with no matching Unit are
listed as not imported. If two Units share a page or the chapters cannot be
matched reliably, use individual Unit uploads. This does not create Units or
replace existing banks. Each PDF bank has **View PDF**. A registered school's
**Subjects & curriculum** also lists the banks it inherits from its syllabus,
marked **Shared syllabus**; they are removed only from that syllabus library.
The standard question-bank option still accepts
**Paste plain-text questions** (up to 100 KB) for either scope. To create a Unit
by pasting textbook content instead, choose
**Create one Unit from pasted plain text or .txt file**, then choose **Paste
plain text** (or upload a `.txt` file).

In the student Mastery Path, a concept's lesson step shows **Questions you may
get on this concept** (`MasteryQuestionBank.jsx`) below the lesson. Each
question reveals simple steps one at a time (or all at once), then a
"Remember" hook, the exam-ready answer, and **Teach me as a story**. While Sam
is preparing the questions the panel says so and re-reads quietly; locked
homework withholds it. It is optional study and never changes mastery or
Orchard credit. Apply the backend's `20261223_question_banks.sql` and
`20261225_question_bank_unit_scope.sql` migrations first (see the backend
README). Verify with
`CI=true npm test -- --watchAll=false --runInBand src/components/UnitMasteryPath.test.jsx src/components/OwnerPortal.test.jsx`.

## School, teacher and student forgot password

The School, Teacher and Student login forms include a **Forgot password?** link that
opens `ForgotPasswordPanel`. School admins use their school email as the login
and choose between a code sent to that email or to the school's verified mobile
number. Teachers and students enter their login ID and choose **Email** or
**Mobile number**, with India (+91) selected by default. If the email isn't
valid for the account, the message offers a one-click switch to mobile
verification. After the 6-digit code arrives, users set a new password. A live
checklist shows the rules: at least 8 characters, a letter, a number, a special
character, and different from the current password. On success, the login form
returns with the login ID filled in and a confirmation message. The Flutter app
has the same teacher/student flow in
`mobile/lib/screens/auth/forgot_password_screen.dart`. It has no school login.
Test with
`CI=true npm test -- --watchAll=false src/components/RoleGateway.test.jsx`.

## Multi-lesson curriculum PDF upload

In **Add one lesson manually**, enter the lesson name and either choose PDFs,
paste the lesson's teaching content into **Or paste lesson content**, or use both.
Description remains an optional teacher note, not the teaching content. Pasted
text is saved as a text document and indexed for the lesson's Sam tutor. Up to
200,000 characters are supported; longer pastes stay intact with a visible error
instead of being truncated. Drafts survive save failures; pasted content clears
on success or when switching class/subject to avoid mixing lesson sources.

School > Curriculum Content offers **Add Unit** and **Upload Multi-Unit
PDF** for the selected class/subject. Choose one PDF, select **Detect units**,
review automatically filled names and first/last source-page links, confirm the
boundaries, then create all units. Upload the next part separately: numbering
continues after existing units; duplicate titles or a changed curriculum block
publication rather than overwrite anything.

Clear unit/chapter headings or prominent numbered titles and searchable text are
required. Scanned teaching pages need OCR; units sharing a page or uncertain
boundaries require manual uploads. Previews expire after 15 minutes. Each created
lesson has a physically separate PDF and isolated tutor chunks, not a copy of the
whole textbook. Deploy the updated backend and website together.
Run `CI=true npm test -- --watch=false --runInBand --runTestsByPath src/components/SchoolDashboard.test.jsx`.

## Student Unit Tutor streaming

The student AI Tutor shows Sam's text while it is being generated instead of
waiting for the whole answer. Unit Sam captions also update progressively.
Partial text is separate from chat history, has no voice action, and disappears
on Stop, a failed stream, or a change of subject/unit. The final approved reply
replaces it and supplies the existing followups and voice playback.

If any homework is locked, replies stay hidden until the existing safety review
approves them, including questions that appear unrelated. AI models, prompts and
token limits are unchanged. Teacher chat is unchanged; Home Sam uses its own stream below.
This streams text, not audio, and does not guarantee a shorter full-answer time.

Deploy the backend's `/chat/stream` endpoint first, then rebuild/deploy this
website with the production API setting from `infra/aws/deploy.sh`. Missing
stream support, interrupted responses and authorization errors remain visible;
they are not retried as duplicate chat requests.
Run `CI=true npm test -- --watchAll=false --runInBand src/chatStreaming.test.js src/components/StudentDashboard.performance.test.jsx`.
See [the backend protocol](../backend/README.md#student-unit-tutor-streaming).

## Home Sam voice

Sam shows two small bubbles leading to a cloud while thinking. Home Sam loads
the homework safeguards during class-material retrieval and still checks the
reply before displaying it.

Home and AI Tutor share the thinking pose: the palm faces inward and slim,
folded knuckles rest under the chin. Other gestures use their existing poses.
All poses share individually tapered fingers, slimmer palms/thumbs, and softer
joint outlines, with blended wrist and knuckle edges in both hand views.
The side-view palm follows the outer finger joints and blends along their first
bones, rather than ending in a separate flat knuckle plate.
Web Home and Unit Sam use the app's cropped `520 × 590` view starting at y=96,
its breathing amplitude/timing, and circular face/palm shading. Profile palm
lighting stays anchored in hand coordinates as fingers curl. Each web avatar
owns its SVG gradients, masks and animated mouth clip, so simultaneous Sam
instances cannot interfere with one another. Browser/Flutter rasterization
and font rendering can still differ slightly.
Speech reactions use eased head/brow movement, quieter hand accents, and a
one-time greeting wave. Teeth/tongue are visible only with an open mouth.
Speech gestures start only after audible speech, at most once per phrase and
five seconds apart. Neutral explanatory poses replace random pointing/large
poses; hands rest after each gesture rather than switching mid-sentence.
Silence cannot trigger a new gesture, and speech ending immediately starts a
smooth return to rest. Listening/thinking and explicit celebration retain their
poses; voice callbacks, playback, and chat behavior are unchanged.
Measured audio still drives the lips directly, including genuine silence.
When waveform data is unavailable (such as some streamed audio), the lips
use continuous fallback syllables only while speaking, without the artificial
phrase pauses used to pace gestures. Gesture timing is unchanged.

Home-page Sam has a top-right **Speed** selector with 1x and 2x
playback. It applies immediately to generated audio and is retained while the
Home component remains mounted. Browser speech fallback applies a changed
speed from the next segment if the browser cannot change a spoken utterance.
The speed setting does not affect lesson AI Tutor playback.

After the text reply arrives, speech starts with a short segment (at most 160
characters), with the next segment prepared during playback. Segments play
sequentially; mute, closing, a new question, recording or unmounting invalidates
pending audio so old replies cannot restart. Actual startup time still depends
on the voice service and network. See "Streamed Sam audio" below for byte-level playback.
Run `CI=true npm test -- --watch=false --runInBand --runTestsByPath src/components/QuickSamBubble.test.jsx`.

Home Sam now uses `/chat/quick-stream` for progressive text and shows an enabled
Stop button while generating. Partial text is kept out of conversation history
and removed on Stop/error/close. Fully approved text replaces it before voice
preparation finishes. If any assignment is locked, draft text still stays hidden
until the existing homework check completes.

When voice is enabled, the backend can prepare one plain English opening (at most
160 characters) while generating/reviewing the answer. Audio stays server-side
until that opening matches the approved reply. The browser reuses it without a
duplicate TTS request, and prepares the remainder during sequential playback.
Stop also cancels pending opening audio. Regional speech retains its existing
complete script/safety verification; prompts, models, voices and speed controls
are unchanged. Cancelled/rewritten replies can incur a small unused-prefetch cost.
Deploy the backend and website together; `/chat/quick` mobile callers are unchanged.
Run the Home tests above together with `src/chatStreaming.test.js`.

## Sam voice startup

Unit Tutor's 0.6–1.8x speed control changes active playback immediately and is
used for pending audio, later segments and message Play Voice. Unit clips and
server-prepared openings are synthesized at 1x; the selected rate is applied
only at playback, not twice. Browser speech fallback restarts the current segment
at the selected rate. Home Sam keeps its existing separate controls.

Unit Sam also synthesizes a short first segment, prefetching the remainder while
it plays. Short replies need one TTS request; longer replies use at most two.
Website Unit Sam now opts into server-side opening preparation during answer
generation once an English draft exceeds 160 plain characters. The approved
reply appears in chat and full-screen captions before pending audio finishes.
Matching opening audio is reused, never played before approval or synthesized
twice. Stop while awaiting audio keeps the approved text but prevents late speech.
Short replies retain one whole TTS request. Ordinary text and mobile streams keep
their original protocol; regional speech keeps complete generation/verification.
Audio plays sequentially, and lip-sync initialization does not delay playback.
Both Sam experiences cancel speech preparation and unused synthesis on Stop/close.
Regional speech is generated and independently verified in full before splitting;
homework safeguards, prompts, models, voices and speed controls are unchanged.
There are no additional chat-model calls, but splitting a longer Unit reply can
add a small TTS request overhead. English retains its 2,200-character voice limit;
overlong regional Unit scripts are rejected, not silently truncated.

This improves the startup pipeline, not full-answer generation time. Deploy the
backend voice cancellation changes and this web build together. Actual latency
and segment-boundary audio quality still need checks after deployment.
Run the Home Sam tests above together with `src/components/StudentDashboard.performance.test.jsx`.

## Streamed Sam audio

Home Quick Sam and Unit Sam request each voice segment from `POST /chat/tts-stream`
(same body and auth as `/chat/tts-audio`) and play MP3 bytes through MediaSource
as they arrive, instead of waiting for the whole segment. A segment prefetched
during playback keeps downloading in the background, so the next part starts
from whatever has arrived. `src/samVoiceStream.js` holds this logic. Browsers
without MP3 MediaSource support (for example iPhone Safari), or a stream that
fails before any audio arrives, fall back to the existing whole-file
`/chat/tts-audio` request; Stop never triggers that retry. Server-prepared
opening audio (`voiceStart`) and the approval/regional-verification rules are
unchanged. Run `src/samVoiceStream.test.js` with the Sam tests above.

## Homework help with Home Sam

Unsubmitted homework cards, including the latest assignment, have a small raised
**Ask Sam** button at the top right. It navigates to Home and opens the existing
Sam bubble with the selected assignment. Calculations/tasks receive one small
guiding clue; theory receives a memorable concept story and a check question,
not a completed answer. Follow-ups retain the assignment until Sam closes.
Submitted cards do not offer help; scheduled strict exams disable it.
The backend verifies ownership and submission state, reads teacher worksheets,
and preserves the uploaded-class-material teaching boundary. Deploy both the
updated backend and website. No chat conversation IDs or database policies change.
Run the Sam test above plus `src/components/StudentDashboard.performance.test.jsx`.

## Class attendance

Teachers use **Class Records → Attendance** to choose a class and roll-call
date, mark everyone present or absent in one action, and save. Select a student
on the chosen date to correct their mark. **Report Cards** remains in Class
Records; Timetable is also available there. Students use **Home → School Services
→ Attendance** for their percentage and monthly calendar. Saved present and
absent days show a tick or cross; days without a saved mark remain unrecorded.

Students can use **School Services → Leaves** to choose a date in the school
period, write a message and ask a parent to draw a signature. A drawn signature
is not independently verified. Previous requests are collapsed by date and can
be expanded to show the message and signature. Teachers can open the student's attendance row
to read current and upcoming requests. A request unchecks an unsaved register
or updates an existing saved mark to absent; teachers can subsequently correct it.
Teachers can select and edit past dates within the school period; future dates
are unavailable. Leave notifications disappear after the day following the
absence ends in the school time zone (Asia/Kolkata); request history remains
available. Students can submit only one request per date. Unsaved registers do
not count towards attendance totals. Apply
`backend/db/migrations/20261203_student_leave_requests.sql` and
`backend/db/migrations/20261204_leave_request_unique_student_date.sql` before deploying
the updated backend and clients.

## Teacher Students progress snapshot

The **Students → Progress Snapshot** chart spaces date labels and markers across
the selected Daily or Monthly range so long reporting periods remain readable.
The trend line and CSV export still use all recorded points.

## Teacher homework autocorrection

Students > Homework Status keeps its submission viewer and Autocorrect action.
The shared backend sends both typed answers and submitted photos, alongside
the teacher's questions/worksheet images, to a vision-capable model. AI returns
a suggested score and corrections for teacher review; Submit is still required
to publish the grade. Missing/unreadable images, AI service failures and invalid
grading responses show errors rather than guessed grades. Deploy the updated
backend for image recognition in both the website and Flutter app.
Server-side exam-marking profiles check language spelling/punctuation/grammar,
essential mathematical working, subject facts/reasoning and visible diagrams.
Feedback lists distinct evidenced errors concisely; deductions follow the task
and teacher criteria, not arbitrary step counts or artistic neatness. These
marking updates require backend deployment only; the review/Submit flow is unchanged.

## Strict mock exams

Teachers can enable **Strict exam** when assigning a scheduled test. The
**Exam monitor** dropdown beside Assigned shows paused students, incident
reasons/counts, individual Resume actions and **Resume all** for paused students
in that exam; it updates every five seconds. At the scheduled closing time
(for example, after a one-hour exam), the monitor and incidents disappear
automatically, including when polling is offline. Saved results are retained.
Only the assigning teacher can resume students. Assigned strict exams are
locked against edits; use Reuse for a new draft.

Students receive a warning before starting. Leaving the test, changing the
page/hash, hiding the tab or blurring the window locks answers for that student,
without pausing anyone else or stopping the server-synchronized countdown. Failed answer saves
retry while access is locked. Reloads and another device cannot clear a server
pause. AI Tutor/Quick Sam are unavailable throughout the active scheduled
window until submission. At schedule end, saved answers are finalized and
Tutor access returns, even if the student was paused.

Install the additive `backend/db/migrations/20261112_strict_mock_exams.sql`
migration first, then deploy the backend and updated web/mobile clients.
Client detection is best-effort: normal browsers cannot prevent switching
tabs/apps, and interruptions are reviewable events, not proof of cheating.
No camera/screen surveillance is used. Network loss can also pause a test.
Run `CI=true npm test -- --watch=false --runInBand --runTestsByPath src/hooks/useStrictExam.test.jsx src/components/StudentDashboard.performance.test.jsx`.

## School administrator account and support

School-admin website support offers direct Call and WhatsApp links in both
Report an issue and Connect to a technician. Other portal roles do not render
these options. WhatsApp opens externally with a generic, editable message and
does not automatically send account details, form contents or chat history.
External conversations are not tracked in Your requests; the existing ticket
form and replies remain available. This is role-specific UI, not a private
contact-number storage mechanism.

The school website sidebar's school name opens an account dropdown on every section:
school name, administrator role, login email, branch and location. School ID and
Logout are not shown in the card; the sidebar footer retains Logout.
It supports keyboard activation, Escape, outside-click and
focus-away dismissal. School login retains branch/location from the existing
authentication response; older saved sessions need a fresh login to populate
those fields. Unavailable details are labelled explicitly. No new endpoint or
database migration is required.

## Loading and refresh performance

Portal dashboards and the owner portal load as separate JavaScript chunks, only
when their role/path is opened. Login/logout hash clearing and the dashboard
layout are unchanged. A failed portal load offers an explicit Reload action.

The student dashboard retains Home summaries but defers Calendar, Library,
learning timeline, tutor lessons and chat until their section is opened.
Profile/settings and the existing daily check-in still initialize once.
Visible panels refresh in the background, reuse recently fetched data on quick
revisits, and skip overlapping scheduled requests. Hidden browser tabs pause
refreshes and refresh stale visible data when returning. Tutor history polls
only while AI Tutor is open. User actions still refresh their affected data.
Errors continue to appear through the existing panel messages.

The student tutor's Stop button cancels the current request immediately.
Backend model cancellation depends on the server detecting the disconnect;
network intermediaries can delay or hide it.

Full-screen Unit Sam uses one mic like Home Sam: tap to record, then tap again
to transcribe and send immediately, without a review field or separate Send.
During transcription/reply/playback, the same control stops the pending work.
Closing Sam or changing Unit prevents stale recordings from being sent. Explain
Back voice still uses its existing evaluation flow; the main typed chat remains.
Home Quick Sam is unchanged.

The teacher dashboard makes one initial roster request; the same filter effect
continues to refresh it when search or class selection changes.

Student, teacher and school web portals omit manual Refresh buttons. Existing
background updates and post-save reloads remain active; browser reload fetches
fresh data. Failed requests still offer retry controls where available.

Regression checks:
`CI=true npm test -- --watchAll=false --runInBand src/hooks/useVisiblePanels.test.js src/components/StudentDashboard.performance.test.jsx src/App.test.js`.

## Natural Orchard artwork

Orchard retains its overview within the logged-in student dashboard while
refreshing on revisit. Its side panel and expanded view share an in-flight tree
request; an already-loaded selected tree is reused on expansion. Returning from a
tree refreshes both the overview and selected detail so learning/review changes
remain visible. Detail errors offer Retry rather than silently disappearing.

Tree sprites prefer transparent WebP copies (maximum 768 pixels, quality 90),
with original PNG fallbacks. Originals remain unchanged. After replacing artwork,
run `node scripts/optimize-orchard-art.js` from `web/` with `cwebp` installed and
deploy the generated WebP files alongside the website. Current 82 optimized
images total about 2.66 MB versus 67.95 MB of PNG originals; only images used by
rendered trees are requested, so this is not each page's total download size.
Native Flutter keeps the original bundled PNGs but decodes tree/fruit images at
their displayed physical size to reduce image-memory overhead.

Regression checks:
`CI=true npm test -- --watchAll=false --runInBand src/components/StudentOrchard.test.jsx src/components/orchard/TreeSprite.test.jsx`.

The student Orchard matches mobile: Mathematics earns acorns, Science apples,
English cherry rewards, Social Studies oranges, Computer pears and Hindi mangoes.
Catalog tree identifiers are preserved; dynamic-subject palettes reuse these
natural themes. A cherry pair is one lesson-mastery reward.

Lemon, peach, plum and strawberry complete the ten-design pool. New school subjects
automatically receive unused designs before designs are reused. Assignments are
saved per school by the backend and remain stable when new subjects are added.
Both clients render the returned `treeType`; even subjects sharing a design keep
independent chapter growth and fruit counts. See [backend assignment setup](../backend/README.md).
Strawberry uses the `strawberry` tree key and `public/assets/orchard/strawberry/`
folder. Older `coconut` assignments normalize to strawberry and remain supported
as a client alias. No additional migration is needed; existing growth is preserved.

Seeds, sprouts and young plants have distinct PNGs on transparent 2048 x 2048
canvases. Later growth artwork reuses the supplied oak images. Each fully mastered
Golden Fruit chapter earns one fruit at the measured oak coordinates. Beyond nine,
additional fruit sprites appear in the upper canopy without limiting the count.
Both clients use byte-identical assets and matching positioning calculations.
Completion percentages, rewards, retention requirements and school scoping are unchanged.
Returning from an expanded tree refreshes both overview data and selected chapter
details, so completed chapters do not remain displayed as the next unfinished lesson.

Deploy the backend providing `masteredChapters` before the updated clients.
Without this count, no mastery is inferred from ordinary completion.
Apply `backend/db/migrations/20261112_orchard_school_tree_assignments.sql` once
before deploying the backend with stable school assignments; no existing table
or policy is changed. Artwork is in `public/assets/orchard/`; its build script
and source-sheet workflow are documented in [mobile](../mobile/README.md).

## School Student Progress

Open **Student Progress** from the School Admin sidebar (`#progress`). Search by
student name with **All classes** selected to search the whole school, or narrow
the list by class. Student results are paginated locally after the complete
school-scoped roster is retrieved, so search includes students on every page.
**Clear filters** returns to school-wide search.

The selected student sees the same shared `StudentProgress` and embedded
`StudentReportCard` components as the teacher portal: learning score, skill and
subject growth, daily/monthly trends, released exam results and pending subjects.
Learning and exam graphs update every minute while open. Saving the school
calendar immediately reloads the selected reports. Reports are read-only and use
the authenticated `/school/*` APIs; student and teacher flows are unchanged.
The picker stacks above reports on narrow screens. No mobile changes are included.

## Login welcome assistant

The bottom-right headset bubble opens a polished public AcademiX feature guide.
It introduces the personal AI tutor, homework/exam practice, progress graphs,
school branding and custom feature development. Login and invite forms are
unchanged; the assistant does not create accounts or read their credentials.

The public guide prioritizes practical scenarios over generic “app” or “feature”
keywords. Fee payments and Attendance/Transport/Medical Info previews are not
described as live workflows; unverified features are referred to admin rather
than promised. It covers submission mistakes, connectivity, interrupted tests,
learning reports versus school marks, Orchard mastery, lesson visibility, login
access and AI answer limitations. No private accounts or school records are read.
Short follow-ups can use the last four user questions, validated/redacted by the
backend (2,000 characters each); bot replies are excluded and this context is not
persisted. Explicit new topics override previous questions.

Deploy the backend before the website. Regression checks:
`cd backend && node --test -r ts-node/register src/support/visitor-guide.test.ts src/support/visitor.test.ts`
and `cd web && CI=true npm test -- --watchAll=false --runInBand src/components/WelcomeAssistant.test.jsx`.

**Talk to admin** asks for enquiry details and consent, then verifies the
visitor's email before sending the request. Admin receives an email notification
and replies in the MFA owner page's **School enquiries** tab. Visitors receive
reply notifications and can return to the assistant in the same browser.
`AcademiX.enquiry` stores only the enquiry ID and private chat token; access
expires after 30 days. Forgetting browser access does not delete the admin's
saved enquiry. The chat does not import incoming email replies.

Visitors can optionally select a country code and enter a mobile number with explicit
WhatsApp contact permission. Country-specific length and numbering patterns are
validated in the form and backend using `libphonenumber-js/max`, rather than a
single fixed digit count. National leading zeros are handled by the phone metadata.
Email verification is still required. Format validation does not verify ownership
or whether the number is registered on WhatsApp. The admin sees
the number and a manual WhatsApp contact link; numbers are visitor-supplied, not
verified. WhatsApp conversations do not sync into the website chat. This addition
requires the follow-up `20261111_school_enquiry_whatsapp.sql` migration before
deploying the updated backend and website.

The dialog supports Escape, focus restoration, responsive scrolling and reduced
motion. Errors and failed notifications are visible; user-initiated sends show
feedback, while conversations refresh silently in the background.

See the [backend setup](../backend/README.md#public-school-enquiries) before
deployment: one new migration plus configured SMTP are required for admin chat.
No mobile UI changes are included.

## Available Scripts

In the project directory, you can run:

### `npm start`

Runs the app in the development mode.\
Open [http://localhost:3000](http://localhost:3000) to view it in your browser.

The page will reload when you make changes.\
You may also see any lint errors in the console.

### `npm test`

Launches the test runner in the interactive watch mode.\
See the section about [running tests](https://facebook.github.io/create-react-app/docs/running-tests) for more information.

### `npm run build`

Builds the app for production to the `build` folder.\
It correctly bundles React in production mode and optimizes the build for the best performance.

The build is minified and the filenames include the hashes.\
Your app is ready to be deployed!

See the section about [deployment](https://facebook.github.io/create-react-app/docs/deployment) for more information.

### `npm run eject`

**Note: this is a one-way operation. Once you `eject`, you can't go back!**

If you aren't satisfied with the build tool and configuration choices, you can `eject` at any time. This command will remove the single build dependency from your project.

Instead, it will copy all the configuration files and the transitive dependencies (webpack, Babel, ESLint, etc) right into your project so you have full control over them. All of the commands except `eject` will still work, but they will point to the copied scripts so you can tweak them. At this point you're on your own.

You don't have to ever use `eject`. The curated feature set is suitable for small and middle deployments, and you shouldn't feel obligated to use this feature. However we understand that this tool wouldn't be useful if you couldn't customize it when you are ready for it.

## Learn More

You can learn more in the [Create React App documentation](https://facebook.github.io/create-react-app/docs/getting-started).

To learn React, check out the [React documentation](https://reactjs.org/).

### Code Splitting

This section has moved here: [https://facebook.github.io/create-react-app/docs/code-splitting](https://facebook.github.io/create-react-app/docs/code-splitting)

### Analyzing the Bundle Size

This section has moved here: [https://facebook.github.io/create-react-app/docs/analyzing-the-bundle-size](https://facebook.github.io/create-react-app/docs/analyzing-the-bundle-size)

### Making a Progressive Web App

This section has moved here: [https://facebook.github.io/create-react-app/docs/making-a-progressive-web-app](https://facebook.github.io/create-react-app/docs/making-a-progressive-web-app)

### Advanced Configuration

This section has moved here: [https://facebook.github.io/create-react-app/docs/advanced-configuration](https://facebook.github.io/create-react-app/docs/advanced-configuration)

### Deployment

This section has moved here: [https://facebook.github.io/create-react-app/docs/deployment](https://facebook.github.io/create-react-app/docs/deployment)

### `npm run build` fails to minify

This section has moved here: [https://facebook.github.io/create-react-app/docs/troubleshooting#npm-run-build-fails-to-minify](https://facebook.github.io/create-react-app/docs/troubleshooting#npm-run-build-fails-to-minify)
# Learning progress

Progress graphs use the shared `GET /progress/learning-score` history: understanding,
tree growth, tests/mock tests, practice and homework all contribute. Both graph
ranges and the current subject score use the same backend formula. Homework is
included in the subject's score breakdown; no client-side game-only calculation
or migration is needed. Deploy the backend changes to update the calculation.
