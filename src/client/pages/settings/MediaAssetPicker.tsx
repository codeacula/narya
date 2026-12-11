import React from 'react';
import type { MediaAsset } from '../../../shared/api';
import { MAX_ASSETS_PER_STEP } from './automation';
import { settingsSection } from './sections';
import { assetChips, assetPickerOptions } from './assetPickerLogic';
import { useSettingsNav } from './settingsNav';

/**
 * The play_media step's asset picker: what is chosen, as chips in play order, and a
 * search box that drops its matches down under it. Type to narrow, ↑/↓ and Enter to
 * add, Backspace in the empty box to take the last one off, Esc to close.
 */
export function MediaAssetPicker({
  assetIds,
  assets,
  disabled,
  onChange,
}: {
  assetIds: string[];
  assets: MediaAsset[];
  disabled: boolean;
  onChange: (next: string[]) => void;
}) {
  const nav = useSettingsNav();
  const listId = React.useId();
  const [query, setQuery] = React.useState('');
  const [open, setOpen] = React.useState(false);
  const [highlight, setHighlight] = React.useState(0);

  const chips = assetChips(assetIds, assets);
  const atLimit = assetIds.length >= MAX_ASSETS_PER_STEP;
  const { options, more } = assetPickerOptions(assets, assetIds, query);
  const showList = open && !disabled && !atLimit;

  const add = (id: string) => {
    if (atLimit || assetIds.includes(id)) return;
    onChange([...assetIds, id]);
    setQuery('');
    setHighlight(0);
  };
  const remove = (id: string) => onChange(assetIds.filter(entry => entry !== id));

  if (assets.length === 0 && assetIds.length === 0) {
    return (
      <div className="command-empty">
        No media assets yet.{' '}
        <button type="button" className="wb-link" onClick={() => nav.goTo('content')}>Add them in {settingsSection('content').label} →</button>
      </div>
    );
  }

  return (
    <div className="asset-picker">
      {chips.length > 0 ? (
        <ol className="asset-chips" aria-label="Chosen media, in play order">
          {chips.map((chip, index) => (
            <li key={chip.id} className={'asset-chip' + (chip.problem ? ' asset-chip--broken' : '')}>
              <span className="asset-chip-order" aria-hidden="true">{index + 1}</span>
              <span className="asset-chip-label">{chip.label}</span>
              {chip.kind ? <span className="asset-chip-kind">{chip.kind}</span> : null}
              {chip.problem ? <span className="asset-chip-problem">{chip.problem}</span> : null}
              <button
                type="button"
                className="asset-chip-remove"
                aria-label={`Remove ${chip.label}`}
                disabled={disabled}
                onClick={() => remove(chip.id)}
              >
                ×
              </button>
            </li>
          ))}
        </ol>
      ) : null}
      <div className="asset-search">
        <input
          type="text"
          role="combobox"
          aria-expanded={showList}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={showList && options[highlight] ? `${listId}-${options[highlight]!.id}` : undefined}
          className="asset-search-input"
          value={query}
          disabled={disabled || atLimit}
          placeholder={atLimit
            ? `Limit reached (${MAX_ASSETS_PER_STEP})`
            : chips.length === 0 ? 'Search media to add…' : 'Add another…'}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onChange={event => { setQuery(event.target.value); setOpen(true); setHighlight(0); }}
          onKeyDown={event => {
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              setOpen(true);
              setHighlight(index => Math.min(index + 1, Math.max(0, options.length - 1)));
            } else if (event.key === 'ArrowUp') {
              event.preventDefault();
              setHighlight(index => Math.max(0, index - 1));
            } else if (event.key === 'Enter') {
              // Never submit the action from here: Enter picks the highlighted match.
              event.preventDefault();
              const option = options[highlight];
              if (showList && option) add(option.id);
            } else if (event.key === 'Escape') {
              if (open) { event.preventDefault(); event.stopPropagation(); setOpen(false); }
            } else if (event.key === 'Backspace' && !query && assetIds.length > 0) {
              remove(assetIds[assetIds.length - 1]!);
            }
          }}
        />
        {showList ? (
          <ul className="asset-options" id={listId} role="listbox" aria-label="Media to add">
            {options.length === 0 ? (
              <li className="asset-option-none" role="presentation">
                {query.trim() ? `No media matches “${query.trim()}”.` : 'Every asset is already chosen.'}
              </li>
            ) : options.map((asset, index) => {
              const problem = !asset.enabled ? 'disabled' : !asset.available ? 'file missing' : null;
              return (
                <li
                  key={asset.id}
                  id={`${listId}-${asset.id}`}
                  role="option"
                  aria-selected={index === highlight}
                  className={'asset-option' + (index === highlight ? ' is-active' : '') + (problem ? ' is-broken' : '')}
                  // mousedown, not click: the input's blur would close the list first.
                  onMouseDown={event => { event.preventDefault(); add(asset.id); }}
                  onMouseEnter={() => setHighlight(index)}
                >
                  <span className="asset-option-label">{asset.label}</span>
                  <span className="asset-chip-kind">{asset.kind}</span>
                  {problem ? <span className="asset-chip-problem">{problem}</span> : null}
                </li>
              );
            })}
            {more > 0 ? (
              <li className="asset-option-more" role="presentation">{more} more: keep typing to narrow it down.</li>
            ) : null}
          </ul>
        ) : null}
      </div>
    </div>
  );
}
