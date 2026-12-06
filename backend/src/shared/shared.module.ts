import { Module } from '@nestjs/common';
import { LocalFeedService } from './local-feed.service';
import { CurriculumMaterialCache } from './curriculum-material-cache';

@Module({
  providers: [LocalFeedService, CurriculumMaterialCache],
  exports: [LocalFeedService, CurriculumMaterialCache]
})
export class SharedModule {}