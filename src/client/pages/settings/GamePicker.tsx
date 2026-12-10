import React, { useCallback, useState } from 'react';
import { Icon } from '../../ui/icons';
import type { RewardStreamCategory, TwitchCategorySuggestion } from '../../../shared/api';
import { getCategorySuggestions } from '../../services/dashboard';
import { suggestionFace, suggestionFailedText, useDebouncedSuggestions } from '../../suggestions';

/**
 * Type-ahead over Twitch categories, for anything that claims games (category modules,
 * checklists). A game already claimed elsewhere is marked, not hidden — the server is
 * the authority on the claim and returns 409, so the picker only warns.
 */
export function GamePicker({
  games,
  claimedElsewhere,
  disabled,
  onChange,
  label,
  emptyText,
  hint,
  conflictVerb = 'claimed by',
}: {
  games: RewardStreamCategory[];
  /** Game id → the name of whatever else already holds it. */
  claimedElsewhere: Map<string, string>;
  disabled: boolean;
  onChange: (next: RewardStreamCategory[]) => void;
  label: string;
  emptyText: string;
  hint: React.ReactNode;
  /** How a conflict reads: "claimed by Minecraft", "linked to Factorio goals". */
  conflictVerb?: string;
}) {
  const [query, setQuery] = useState('');
  const fetcher = useCallback((value: string) => getCategorySuggestions(value), []);
  const { suggestions, loading, error: searchError } = useDebouncedSuggestions<TwitchCategorySuggestion>(query, fetcher);
  const searchFace = suggestionFace({ loading, error: searchError, count: suggestions.length });

  const add = (suggestion: TwitchCategorySuggestion) => {
    if (games.some(game => game.id === suggestion.id)) return;
    onChange([...games, { id: suggestion.id, name: suggestion.name }]);
    setQuery('');
  };

  return (
    <div className="field settings-wide-field">
      <span>{label}</span>

      <div className="module-game-list">
        {games.length === 0 ? (
          <div className="command-empty">{emptyText}</div>
        ) : games.map(game => {
          const owner = claimedElsewhere.get(game.id);
          return (
            <span className={'module-game' + (owner ? ' module-game--conflict' : '')} key={game.id}>
              {game.name}
              {owner && <em> — {conflictVerb} {owner}</em>}
              <button
                className="module-game-remove"
                type="button"
                disabled={disabled}
                title={`Remove ${game.name}`}
                aria-label={`Remove ${game.name}`}
                onClick={() => onChange(games.filter(entry => entry.id !== game.id))}
              >
                <Icon name="x" size={12} aria-hidden="true" />
              </button>
            </span>
          );
        })}
      </div>

      <input
        value={query}
        disabled={disabled}
        placeholder="Search Twitch categories…"
        onChange={event => setQuery(event.target.value)}
      />

      {query.trim().length >= 2 && (
        <div className="module-suggestions">
          {searchFace === 'searching' && <div className="command-empty">Searching…</div>}
          {searchFace === 'failed' && <div className="command-empty command-empty--error">{suggestionFailedText(searchError ?? '')}</div>}
          {searchFace === 'none' && <div className="command-empty">No matches</div>}
          {suggestions.map(suggestion => {
            const owner = claimedElsewhere.get(suggestion.id);
            const already = games.some(game => game.id === suggestion.id);
            return (
              <button
                className="module-suggestion"
                type="button"
                key={suggestion.id}
                disabled={disabled || already}
                onClick={() => add(suggestion)}
              >
                <span>{suggestion.name}</span>
                {already && <span className="media-asset-tag">added</span>}
                {!already && owner && <span className="media-asset-tag media-asset-tag--broken">{conflictVerb} {owner}</span>}
              </button>
            );
          })}
        </div>
      )}

      <small className="action-hint">{hint}</small>
    </div>
  );
}
