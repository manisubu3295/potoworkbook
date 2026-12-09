import { BadRequestException, ForbiddenException, NotFoundException, ConflictException } from '@nestjs/common';

/** Friendly errors: say what went wrong and how to fix it. */
export const fail = {
  bad: (message: string, fix?: string) => new BadRequestException({ message, fix }),
  forbidden: (message = 'You do not have permission to do this.', fix = 'Ask an Admin if you need access.') =>
    new ForbiddenException({ message, fix }),
  notFound: (what: string) => new NotFoundException({ message: `${what} was not found.`, fix: 'It may have been removed. Go back and refresh the list.' }),
  conflict: (message: string, fix?: string) => new ConflictException({ message, fix }),
};
