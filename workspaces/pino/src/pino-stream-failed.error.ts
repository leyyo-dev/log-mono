import { BaseError } from '@leyyo/core';

/** The pino stream failed (a full disk, a dead transport worker); its lines go to the console. */
export class PinoStreamFailedError extends BaseError {
  static override readonly defMessage: string = 'The pino stream failed';
}
