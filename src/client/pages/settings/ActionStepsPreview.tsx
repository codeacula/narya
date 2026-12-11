import type { Action, Counter, MediaAsset } from '../../../shared/api';
import { inlineStepLine, STEP_TYPE_LABELS, stepTestTag } from './automation';
import { Chip } from './Workbench';

/**
 * A trigger's linked action, read-only, inside the trigger editor: its steps in order,
 * each tagged with what a Test press does with it (STEP_TEST_BEHAVIOR), and a way over
 * to the action itself. Editing the steps stays on the Actions page, because one action
 * can be run by several triggers.
 */
export function ActionStepsPreview({
  action,
  usedBy,
  assets,
  counters,
  onOpen,
}: {
  action: Action;
  /** How many triggers run this action, this one included. */
  usedBy: number;
  /** Undefined until loaded: a media step then says "2 assets" rather than "unknown asset". */
  assets?: MediaAsset[];
  counters?: Counter[];
  onOpen: () => void;
}) {
  return (
    <div className="action-preview">
      <div className="action-preview-head">
        <span className="action-preview-meta">
          {action.steps.length} step{action.steps.length === 1 ? '' : 's'} · used by {usedBy} trigger{usedBy === 1 ? '' : 's'}
          {!action.enabled ? ' · action disabled' : ''}
        </span>
        <button type="button" className="modbtn action-preview-open" onClick={onOpen}>open action →</button>
      </div>
      {action.steps.length === 0 ? (
        <p className="action-preview-empty">No steps yet: this action does nothing.</p>
      ) : (
        <ol className="action-preview-steps">
          {action.steps.map((step, index) => {
            const tag = stepTestTag(step);
            return (
              <li key={step.id} className={'action-preview-step' + (step.enabled ? '' : ' is-off')}>
                <span className="action-preview-num">{index + 1}</span>
                <span className="action-preview-what">{STEP_TYPE_LABELS[step.type]}</span>
                <span className="action-preview-detail">{inlineStepLine(step, assets, counters)}</span>
                <Chip tone={tag.tone} title={tag.title}>{tag.label}</Chip>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
