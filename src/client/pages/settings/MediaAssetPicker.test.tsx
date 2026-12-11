import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { MediaAsset } from '../../../shared/api';
import { assetChips, assetPickerOptions } from './assetPickerLogic';
import { MediaAssetPicker } from './MediaAssetPicker';

const asset = (id: string, label: string, extra: Partial<MediaAsset> = {}): MediaAsset => ({
  id, label, kind: 'audio', sourceType: 'local', src: `/sounds/${id}.mp3`, volume: 1, maxDurationMs: null,
  enabled: true, available: true, createdAt: '', updatedAt: '', ...extra,
});

const library = [
  asset('horn', 'Air horn'),
  asset('quack', 'Quack'),
  asset('trombone', 'Sad trombone', { available: false }),
  asset('fanfare', 'Fanfare', { kind: 'video', src: '/clips/fanfare.mp4' }),
  asset('bonk', 'Bonk', { enabled: false }),
];

describe('asset picker chips', () => {
  test('chosen assets show in play order with their kind', () => {
    expect(assetChips(['quack', 'horn'], library).map(chip => [chip.label, chip.kind, chip.problem]))
      .toEqual([['Quack', 'audio', null], ['Air horn', 'audio', null]]);
  });

  test('a chip says why it will not play, and a deleted asset stays on as a chip', () => {
    expect(assetChips(['trombone', 'bonk', 'gone'], library).map(chip => chip.problem))
      .toEqual(['file missing', 'disabled', 'deleted asset']);
  });
});

describe('asset picker search', () => {
  test('already chosen assets are not offered again', () => {
    const ids = assetPickerOptions(library, ['horn'], '').options.map(option => option.id);
    expect(ids).not.toContain('horn');
  });

  test('playable assets come first, then by label', () => {
    expect(assetPickerOptions(library, [], '').options.map(option => option.label))
      .toEqual(['Air horn', 'Fanfare', 'Quack', 'Bonk', 'Sad trombone']);
  });

  test('every word must match the label, kind or file', () => {
    expect(assetPickerOptions(library, [], 'video').options.map(option => option.id)).toEqual(['fanfare']);
    expect(assetPickerOptions(library, [], 'AIR').options.map(option => option.id)).toEqual(['horn']);
    expect(assetPickerOptions(library, [], 'sad clips').options).toEqual([]);
  });

  test('the drop-down is capped instead of scrolling, and says how many more matched', () => {
    const many = Array.from({ length: 17 }, (_, index) => asset(`a${index}`, `Sound ${String(index).padStart(2, '0')}`));
    const { options, more } = assetPickerOptions(many, [], 'sound', 8);
    expect(options).toHaveLength(8);
    expect(more).toBe(9);
  });
});

describe('MediaAssetPicker', () => {
  test('renders chips and a search box, not a checklist of every asset', () => {
    const html = renderToStaticMarkup(
      <MediaAssetPicker assetIds={['quack', 'trombone']} assets={library} disabled={false} onChange={() => undefined} />,
    );
    expect(html).toContain('Quack');
    expect(html).toContain('file missing');
    expect(html).toContain('role="combobox"');
    expect(html).toContain('aria-label="Remove Quack"');
    // The unchosen assets only appear once the search opens.
    expect(html).not.toContain('Air horn');
    expect(html).not.toContain('type="checkbox"');
  });

  test('with no assets at all it points at Media instead', () => {
    const html = renderToStaticMarkup(<MediaAssetPicker assetIds={[]} assets={[]} disabled={false} onChange={() => undefined} />);
    expect(html).toContain('No media assets yet.');
    expect(html).toContain('Add them in Media →');
  });
});
