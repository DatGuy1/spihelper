import { describe, expect, test } from 'bun:test';
import { replaceSockTemplates } from '../../src/actions';

describe('replaceSockTemplates', () => {
  const newTag = '{{sockpuppeteer\n| 1 = blocked\n}}';

  test('keeps the line break before a tag that follows other content', () => {
    const page = '{{Foo banner}}\n{{sockmaster|blocked|checked=yes}}\n{{mbox|text=Bar}}';
    expect(replaceSockTemplates(page, newTag))
      .toBe(`{{Foo banner}}\n${newTag}\n{{mbox|text=Bar}}`);
  });

  test('replaces a tag at the start of the page without adding a line break', () => {
    expect(replaceSockTemplates('{{sockmaster|blocked}}\nBar', newTag)).toBe(`${newTag}\nBar`);
  });

  test('removes later duplicate tags along with their line', () => {
    const page = 'Foo\n{{sockmaster|blocked}}\n{{sockpuppeteer|blocked}}\nBar';
    expect(replaceSockTemplates(page, newTag)).toBe(`Foo\n${newTag}\nBar`);
  });

  test('keeps a blank line before the replaced tag', () => {
    expect(replaceSockTemplates('Foo\n\n{{sockmaster|blocked}}', newTag)).toBe(`Foo\n\n${newTag}`);
  });

  test('replaces the whole page when it has no tag', () => {
    expect(replaceSockTemplates('Foo', newTag)).toBe(newTag);
  });

  describe('template matching', () => {
    test('replaces a tag with a template nested in it whole', () => {
      const page = 'Foo\n{{sockmaster|blocked|evidence=see {{diff|123}} here}}\nBar';
      expect(replaceSockTemplates(page, newTag)).toBe(`Foo\n${newTag}\nBar`);
    });

    test('replaces a tag transcluded through a redirect', () => {
      expect(replaceSockTemplates('Foo\n{{Puppeteer|blocked}}', newTag)).toBe(`Foo\n${newTag}`);
    });

    test('leaves other templates starting with "sock" alone', () => {
      const page = '{{Sock list|Bar}}\n{{sockmaster|blocked}}';
      expect(replaceSockTemplates(page, newTag)).toBe(`{{Sock list|Bar}}\n${newTag}`);
    });
  });

  describe('duplicate removal', () => {
    test('leaves the line break when a duplicate shares its line with other text', () => {
      const page = '{{sockmaster|blocked}}\nFoo {{sockmaster|blocked}}\nBar';
      expect(replaceSockTemplates(page, newTag)).toBe(`${newTag}\nFoo \nBar`);
    });

    test('removes a duplicate on the last line without leaving a trailing line break', () => {
      const page = '{{sockmaster|blocked}}\nFoo\n{{sockmaster|blocked}}';
      expect(replaceSockTemplates(page, newTag)).toBe(`${newTag}\nFoo`);
    });
  });
});
