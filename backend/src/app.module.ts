import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { RequestPerformanceInterceptor } from './shared/request-performance';
import { SchoolTokenUsage, SchoolTokenUsageInterceptor } from './shared/school-token-usage';
import { ExamControlModule } from './exams/exam-control.module';
import { ChatModule } from './chat/chat.module';
import { DashboardController } from './controllers/dashboard.controller';
import { HealthController } from './controllers/health.controller';
import { HomeworkController } from './controllers/homework.controller';
import { TestsController } from './controllers/tests.controller';
import { ReportCardsController } from './controllers/report-cards.controller';
import { ProgressController } from './controllers/progress.controller';
import { CalendarController } from './controllers/calendar.controller';
import { RewardsController } from './controllers/rewards.controller';
import { LibraryController } from './controllers/library.controller';
import { SettingsController } from './controllers/settings.controller';
import { TeacherController } from './controllers/teacher.controller';
import { CurriculumController } from './controllers/curriculum.controller';
import { OwnerCurriculumController } from './controllers/owner-curriculum.controller';
import { OwnerVisualLearningController, VisualLearningController } from './visual-learning/visual-learning.controller';
import { VisualLearningService } from './visual-learning/visual-learning.service';
import { AuthController } from './controllers/auth.controller';
import { SchoolController } from './controllers/school.controller';
import { OrchardController } from './orchard/orchard.controller';
import { OrchardService } from './orchard/orchard.service';
import { GamesController } from './games/games.controller';
import { FlashcardsService } from './games/flashcards.service';
import { QuizRushService } from './games/quiz-rush.service';
import { LlmService } from './llm/llm.service';
import { LearningScoreService } from './progress/learning-score.service';
import { SupabaseService } from './supabase.service';
import { AuthGuard } from './auth/auth.guard';
import { OwnerAuthService } from './auth/owner-auth.service';
import { OwnerGuard, OwnerIdentityGuard } from './auth/owner.guard';
import { StudentAuthService } from './auth/student-auth.service';
import { EmailService } from './auth/email.service';
import { RegistrationPhoneService } from './auth/registration-phone.service';
import { RegistrationEmailService } from './auth/registration-email.service';
import { PasswordResetService } from './auth/password-reset.service';
import { CurriculumService } from './curriculum/curriculum.service';
import { EmbeddingsService } from './embeddings/embeddings.service';
import { SharedModule } from './shared/shared.module';
import { SupportService } from './support/support.service';
import { SupportController, OwnerSupportController } from './support/support.controller';
import { VisitorController, OwnerEnquiriesController } from './support/visitor.controller';
import { VisitorService } from './support/visitor.service';
import { FcmService } from './notifications/fcm.service';
import { StudentDigestService } from './notifications/student-digest.service';
import { NotificationsService } from './notifications/notifications.service';
import { NotificationsController } from './notifications/notifications.controller';
import { AttendanceController } from './controllers/attendance.controller';
import { AbsenceEmailService } from './notifications/absence-email.service';
import { TimetableController } from './controllers/timetable.controller';
import { SchoolManagementService } from './auth/school-management.service';

@Module({
  imports: [ExamControlModule, ChatModule, SharedModule],
  controllers: [
    VisitorController,
    OwnerEnquiriesController,
    SupportController,
    OwnerSupportController,
    HealthController,
    DashboardController,
    HomeworkController,
    TestsController,
    ReportCardsController,
    ProgressController,
    CalendarController,
    RewardsController,
    LibraryController,
    SettingsController,
    TeacherController,
    CurriculumController,
    OwnerCurriculumController,
    VisualLearningController,
    OwnerVisualLearningController,
    AuthController,
    SchoolController,
    OrchardController,
    GamesController,
    NotificationsController,
    AttendanceController,
    TimetableController
  ],
  providers: [{ provide: APP_INTERCEPTOR, useClass: RequestPerformanceInterceptor }, { provide: APP_INTERCEPTOR, useClass: SchoolTokenUsageInterceptor }, SchoolTokenUsage, SupabaseService, AuthGuard, OwnerAuthService, OwnerGuard, OwnerIdentityGuard, StudentAuthService, SchoolManagementService, EmailService, RegistrationPhoneService, RegistrationEmailService, PasswordResetService, CurriculumService, EmbeddingsService, OrchardService, FlashcardsService, QuizRushService, LlmService, LearningScoreService, SupportService, VisitorService, FcmService, StudentDigestService, NotificationsService, AbsenceEmailService, VisualLearningService]
})
export class AppModule {}
