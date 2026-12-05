import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC = 'mbr:isPublic';

/** Skips JWT authentication and the tenant transaction (login, refresh, health). */
export const Public = () => SetMetadata(IS_PUBLIC, true);
