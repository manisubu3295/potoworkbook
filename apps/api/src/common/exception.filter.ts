import { ArgumentsHost, Catch, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { Prisma } from '@prisma/client';

/** Prisma error codes meaning the database cannot be reached right now. */
/** Messages Postgres / Prisma give while the database restarts or the network drops. */
const DB_DOWN_TEXT = /starting up|shutting down|in recovery mode|Can't reach database|connection (refused|reset|closed|terminated)|Connection terminated|server closed the connection|terminating connection|Timed out fetching a new connection|ECONNRE|ETIMEDOUT|Error querying the database: (FATAL|Server error)/i;
const DB_DOWN = new Set(['P1001', 'P1002', 'P1008', 'P1017', 'P2024', 'P2028']);

/**
 * Last line of defence: errors no handler turned into a clear answer.
 * Bad input and database hiccups get a 4xx / 503 with a plain message instead of
 * "Internal server error"; anything else is logged and passed to Nest's default (500).
 */
@Catch()
export class AppExceptionFilter extends BaseExceptionFilter {
  private log = new Logger('Errors');

  catch(exception: unknown, host: ArgumentsHost) {
    if (exception instanceof HttpException || host.getType() !== 'http') return super.catch(exception, host);
    const mapped = this.map(exception);
    if (!mapped) return super.catch(exception, host);
    const res = host.switchToHttp().getResponse();
    if (res.headersSent) return;
    if (mapped.status >= 500) {
      this.log.warn(`${mapped.status} ${(exception as Error)?.message?.split('\n').pop()}`);
      res.setHeader('Retry-After', '10');
    }
    res.status(mapped.status).json({ statusCode: mapped.status, message: mapped.message, fix: mapped.fix });
  }

  private map(e: unknown): { status: number; message: string; fix?: string } | null {
    if (e instanceof Prisma.PrismaClientKnownRequestError) {
      if (DB_DOWN.has(e.code) || DB_DOWN_TEXT.test(e.message)) return dbDown();
      switch (e.code) {
        case 'P2002':
          return { status: HttpStatus.CONFLICT, message: 'This already exists.', fix: 'Use a different name or number, or open the existing one.' };
        case 'P2025':
        case 'P2001':
          return { status: HttpStatus.NOT_FOUND, message: 'It was not found. It may have been removed.', fix: 'Refresh the page.' };
        case 'P2003':
          return { status: HttpStatus.CONFLICT, message: 'This is still linked to other records.', fix: 'Remove or change the linked records first.' };
        case 'P2000':
          return { status: HttpStatus.BAD_REQUEST, message: 'One of the values is too long.', fix: 'Shorten it and try again.' };
        case 'P2006':
        case 'P2007':
        case 'P2009':
        case 'P2012':
        case 'P2019':
        case 'P2020':
        case 'P2023':
          return badInput();
        case 'P2034':
          return { status: HttpStatus.CONFLICT, message: 'Someone else changed this at the same moment.', fix: 'Try again.' };
      }
      // raw query errors: Postgres codes inside the message
      if (/\b(23505)\b/.test(e.message)) return { status: HttpStatus.CONFLICT, message: 'This already exists.', fix: 'Try again.' };
      if (/\b(40001|40P01|55P03)\b/.test(e.message)) return { status: HttpStatus.CONFLICT, message: 'Someone else changed this at the same moment.', fix: 'Try again.' };
      if (/\b(22007|22008|22P02|22003)\b/.test(e.message)) return badInput();
      return null;
    }
    if (e instanceof Prisma.PrismaClientValidationError) return badInput();
    if (e instanceof Prisma.PrismaClientInitializationError || e instanceof Prisma.PrismaClientRustPanicError) return dbDown();
    if (e instanceof Prisma.PrismaClientUnknownRequestError && DB_DOWN_TEXT.test(e.message)) return dbDown();
    if (e instanceof RangeError && /time value|date/i.test(e.message)) return badInput();
    if (e instanceof URIError) return badInput();
    if (e instanceof Error && /Transaction API error|Unable to start a transaction|Transaction already closed/i.test(e.message)) return busy();
    return null;
  }
}

const badInput = () => ({ status: HttpStatus.BAD_REQUEST, message: 'Some details are missing or in the wrong form.', fix: 'Check the dates, numbers and choices, then try again.' });
const dbDown = () => ({ status: HttpStatus.SERVICE_UNAVAILABLE, message: 'The database is not answering just now.', fix: 'Wait a minute and try again. Nothing was saved from this attempt.' });
const busy = () => ({ status: HttpStatus.SERVICE_UNAVAILABLE, message: 'The server is very busy just now.', fix: 'Wait a few seconds and try again. Nothing was saved from this attempt.' });
