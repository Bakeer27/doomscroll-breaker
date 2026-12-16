import {
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from 'class-validator';

@ValidatorConstraint({ name: 'canonicalDomain', async: false })
export class CanonicalDomainValidator implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    // Extension clients send a normalized hostname rather than a URL or www-prefixed value.
    if (
      typeof value !== 'string' ||
      value !== value.trim() ||
      value !== value.toLowerCase() ||
      value.startsWith('www.') ||
      value.length > 253
    ) {
      return false;
    }

    const labels = value.split('.');
    return (
      labels.length >= 2 &&
      labels.every(
        (label) =>
          label.length <= 63 && /^[a-z\d](?:[a-z\d-]*[a-z\d])?$/u.test(label),
      )
    );
  }

  defaultMessage(): string {
    return 'domain must be a lowercase canonical hostname without a protocol, www prefix, port, or path.';
  }
}
