import { Logger } from '@nestjs/common';

// 단위 테스트에서 Nest 기본 로거가 콘솔을 어지럽히지 않도록 끈다
Logger.overrideLogger(false);
