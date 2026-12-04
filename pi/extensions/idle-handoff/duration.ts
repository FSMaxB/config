const MILLISECONDS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;

export function after(instant: Date, duration: Duration): Date {
  return new Date(instant.getTime() + duration.milliseconds);
}

export class Duration {
  readonly milliseconds: number;

  constructor(milliseconds: number) {
    this.milliseconds = milliseconds;
  }

  static ofSeconds(seconds: number): Duration {
    return new Duration(seconds * MILLISECONDS_PER_SECOND);
  }

  static ofMinutes(minutes: number): Duration {
    return Duration.ofSeconds(minutes * SECONDS_PER_MINUTE);
  }

  minus(other: Duration): Duration {
    return new Duration(this.milliseconds - other.milliseconds);
  }

  seconds(): number {
    return this.milliseconds / MILLISECONDS_PER_SECOND;
  }
}
