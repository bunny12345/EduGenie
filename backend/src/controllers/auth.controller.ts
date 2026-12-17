import { BadRequestException, Body, Controller, Get, HttpException, Optional, Param, Post, Req, UseGuards } from '@nestjs/common';
import { StudentAuthService } from '../auth/student-auth.service';
import { OwnerGuard, OwnerIdentityGuard } from '../auth/owner.guard';
import { RegistrationPhoneService } from '../auth/registration-phone.service';
import { PasswordResetService } from '../auth/password-reset.service';
import { SchoolManagementService } from '../auth/school-management.service';
import { AuthGuard } from '../auth/auth.guard';
import { SchoolTokenUsage } from '../shared/school-token-usage';
import { CurriculumService } from '../curriculum/curriculum.service';

type ClientRequest = { ip?: string; headers?: Record<string, string | string[] | undefined> };

// Behind CloudFront/ALB `req.ip` is the proxy, so rate-limit by the original
// client address. Spoofing this only changes the IP bucket; per-account and
// per-contact limits still apply.
function clientIp(req: ClientRequest) {
  const forwarded = req?.headers?.['x-forwarded-for'];
  const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(',')[0]?.trim();
  return first || req?.ip || 'unknown';
}

@Controller('auth')
export class AuthController {
  constructor(
    private readonly studentAuth: StudentAuthService,
    private readonly registrationPhone: RegistrationPhoneService,
    private readonly passwordReset: PasswordResetService,
    @Optional() private readonly schoolManagement?: SchoolManagementService,
    @Optional() private readonly schoolTokenUsage?: SchoolTokenUsage,
    @Optional() private readonly curriculum?: CurriculumService,
  ) {}

  private provisionCurriculum(schoolId: unknown) {
    const id = String(schoolId || '').trim();
    if (!id || !this.curriculum) return;
    this.curriculum.provisionSchoolCurriculum(id)
      .catch((error) => console.warn('School curriculum provisioning failed', error));
  }

  private ownerScope(req: { owner: { id: string } }) {
    return { schoolId: 'owner-school-registration', actorId: req.owner.id };
  }

  private async ownerSchoolScope(req: { owner: { id: string } }, body: any) {
    if (body?.accountId !== undefined) {
      const schoolId = String(body.accountId || '').trim();
      if (!schoolId) throw new BadRequestException('School id is required.');
      if (this.schoolManagement) await this.schoolManagement.assertSchoolExists(schoolId);
      return { schoolId, actorId: req.owner.id };
    }
    return this.ownerScope(req);
  }

  @Post('school/register/phone/request')
  @UseGuards(OwnerGuard)
  async requestSchoolPhone(@Req() req: { owner: { id: string } }, @Body() body: any) {
    const scope = await this.ownerSchoolScope(req, body);
    return this.registrationPhone.request(scope, { ...body, role: 'school' });
  }

  @Post('school/register/phone/verify')
  @UseGuards(OwnerGuard)
  async verifySchoolPhone(@Req() req: { owner: { id: string } }, @Body() body: any) {
    const scope = await this.ownerSchoolScope(req, body);
    return this.registrationPhone.verify(scope, { ...body, role: 'school' });
  }

  @Get('owner/access')
  @UseGuards(OwnerIdentityGuard)
  ownerAccess(@Req() req: { owner: { mfaVerified: boolean } }) {
    return { success: true, mfaVerified: req.owner.mfaVerified };
  }

  @Get('owner/schools')
  @UseGuards(OwnerGuard)
  listOwnerSchools() {
    if (!this.schoolManagement) throw new BadRequestException('School management is not configured.');
    return this.schoolManagement.listSchools();
  }

  @Get('owner/schools/token-usage')
  @UseGuards(OwnerGuard)
  async listOwnerSchoolTokenUsage() {
    if (!this.schoolTokenUsage) throw new BadRequestException('School token usage is not configured.');
    return { success: true, usage: await this.schoolTokenUsage.summary() };
  }

  @Post('owner/schools/:schoolId')
  @UseGuards(OwnerGuard)
  async updateOwnerSchool(
    @Param('schoolId') schoolId: string,
    @Req() req: { owner: { id: string } },
    @Body() body: any
  ) {
    if (!this.schoolManagement) throw new BadRequestException('School management is not configured.');
    const result = await this.schoolManagement.updateSchool(schoolId, req.owner.id, body || {});
    if (body?.syllabus !== undefined) this.provisionCurriculum(schoolId);
    return result;
  }

  @Post('owner/schools/:schoolId/delete')
  @UseGuards(OwnerGuard)
  deleteOwnerSchool(
    @Param('schoolId') schoolId: string,
    @Req() req: { owner: { id: string } },
    @Body() body: any
  ) {
    if (!this.schoolManagement) throw new BadRequestException('School management is not configured.');
    return this.schoolManagement.deleteSchool(schoolId, req.owner.id, body?.confirmation);
  }

  @Post('owner/schools/:schoolId/email/request')
  @UseGuards(OwnerGuard)
  requestOwnerSchoolEmail(
    @Param('schoolId') schoolId: string,
    @Req() req: { owner: { id: string } },
    @Body() body: any
  ) {
    if (!this.schoolManagement) throw new BadRequestException('School management is not configured.');
    return this.schoolManagement.requestEmailVerification(schoolId, req.owner.id, body?.email);
  }

  @Post('owner/schools/:schoolId/email/verify')
  @UseGuards(OwnerGuard)
  verifyOwnerSchoolEmail(
    @Param('schoolId') schoolId: string,
    @Req() req: { owner: { id: string } },
    @Body() body: any
  ) {
    if (!this.schoolManagement) throw new BadRequestException('School management is not configured.');
    return this.schoolManagement.verifyEmailVerification(
      schoolId,
      req.owner.id,
      body?.email,
      body?.challengeId,
      body?.code
    );
  }

  @Post('school/register')
  @UseGuards(OwnerGuard)
  schoolRegister() {
    throw new BadRequestException('School registration requires both email and SMS verification. Use the registration verification flow.');
  }

  @Post('school/register/request-otp')
  @UseGuards(OwnerGuard)
  async schoolRegisterRequestOtp(@Req() req: { owner: { id: string } }, @Body() body: any) {
    const phone = this.registrationPhone.normalize(this.ownerScope(req), 'school', body);
    const res = await this.studentAuth.requestSchoolRegistrationOtp({
      email: body?.email,
      schoolName: body?.schoolName,
      branch: body?.branch,
      location: body?.location,
      syllabus: body?.syllabus,
      password: body?.password,
      phone,
      country: body?.country || 'IN',
      ownerId: req.owner.id
    });
    if (!res.ok) return { success: false, error: res.error };
    return { success: true, message: 'Verification code sent to your email.' };
  }

  @Post('school/register/verify-otp')
  @UseGuards(OwnerGuard)
  async schoolRegisterVerifyOtp(@Req() req: { owner: { id: string } }, @Body() body: any) {
    const res = await this.studentAuth.verifySchoolRegistrationOtp(body?.email, body?.otp, req.owner.id,
      async (contact) => {
        await this.registrationPhone.consume(this.ownerScope(req), 'school', {
          ...contact, phoneVerificationId: body?.phoneVerificationId
        });
      });
    if (!res.ok) return { success: false, error: res.error };
    this.provisionCurriculum((res.school as { id?: string } | undefined)?.id);
    return { success: true, school: res.school };
  }

  @Post('school/login')
  async schoolLogin(@Body() body: any) {
    const res = await this.studentAuth.loginSchool(body?.email, body?.password);
    if (!res.ok) return { success: false, error: res.error };
    return { success: true, role: 'school_admin', token: res.token, school: res.school };
  }

  @Post('teacher/login')
  async teacherLogin(@Body() body: any) {
    const res = await this.studentAuth.loginTeacher(body?.loginId, body?.password);
    if (!res.ok) return { success: false, error: res.error };
    return { success: true, token: res.token, role: res.role, teacher: res.teacher };
  }

  @Post('student/login')
  async studentLogin(@Body() body: any) {
    const res = await this.studentAuth.loginStudent(body?.loginId, body?.password);
    if (!res.ok) return { success: false, error: res.error };
    return {
      success: true,
      token: res.token,
      role: res.role,
      student: res.student
    };
  }

  @Post('session/refresh')
  @UseGuards(AuthGuard)
  refreshSession(@Req() req: { user: { sub: string; role: string; schoolId?: string } }) {
    return { success: true, token: this.studentAuth.renewSession(req.user) };
  }

  @Post('password/forgot/request')
  forgotPasswordRequest(@Req() req: ClientRequest, @Body() body: any) {
    return this.withErrorBody(() => this.passwordReset.request(body, clientIp(req)));
  }

  @Post('password/forgot/reset')
  forgotPasswordReset(@Req() req: ClientRequest, @Body() body: any) {
    return this.withErrorBody(() => this.passwordReset.reset(body, clientIp(req)));
  }

  private async withErrorBody<T>(action: () => Promise<T>) {
    try {
      return await action();
    } catch (error) {
      if (!(error instanceof HttpException)) throw error;
      const response = error.getResponse();
      const message = typeof response === 'object' && response && 'message' in response ? (response as any).message : error.message;
      throw new HttpException({ success: false, error: Array.isArray(message) ? message.join(' ') : String(message) }, error.getStatus());
    }
  }

  @Get('invite/:token')
  async getInvite(@Param('token') token: string) {
    const res = await this.studentAuth.getInvite(token);
    if (!res.ok) return { success: false, error: res.error };
    return { success: true, invite: (res as any).invite };
  }

  @Post('invite/accept')
  async acceptInvite(@Body() body: any) {
    const res = await this.studentAuth.acceptInvite(body?.token, body || {});
    if (!res.ok) return { success: false, error: res.error };
    return {
      success: true,
      token: (res as any).token,
      role: (res as any).role,
      student: (res as any).student,
      teacher: (res as any).teacher
    };
  }
}
