import 'dotenv/config';
import * as path from 'path';
import * as os from 'os';

// Point the app at the test database before any Prisma client is created.
const url = new URL(process.env.TEST_DATABASE_URL as string);
url.searchParams.set('connection_limit', '20');
process.env.DATABASE_URL = url.toString();
process.env.STORAGE_DRIVER = 'local';
process.env.LOCAL_STORAGE_DIR = path.join(os.tmpdir(), 'pow-test-files');
process.env.JWT_SECRET = 'test-secret';
process.env.LOGIN_MAX_ATTEMPTS = '3';
process.env.ANTHROPIC_API_KEY = '';
process.env.QUEUE_INLINE = 'true';
process.env.LOGIN_RATE_LIMIT = '1000';
