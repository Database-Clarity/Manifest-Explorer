/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from 'vitest';
import { useDiffBucketStore } from '../diffBucket';
import { useExplorerStore } from '../explorer';

afterEach(() => {
  useExplorerStore.setState(useExplorerStore.getInitialState());
  useDiffBucketStore.getState().clearAll();
});

describe('shared Explorer links', () => {
  it('opens the requested comparison and retains an item from the same link', () => {
    const explorer = useExplorerStore.getState();
    explorer.hydrateFromHashUrl(
      '#/?item=Stat:1&diffBase=Stat:2&diffTarget=InventoryItem:3&q=accuracy',
    );

    expect(useExplorerStore.getState()).toMatchObject({
      query: 'accuracy',
      mobileInspectorOpen: true,
      history: [{ table: 'DestinyStatDefinition', hash: 1 }],
    });
    expect(useDiffBucketStore.getState()).toMatchObject({
      diffTabOpen: true,
      diffTabActive: true,
      baseKey: 'DestinyStatDefinition:2',
      targetKey: 'DestinyInventoryItemDefinition:3',
    });
    expect(explorer.buildHashUrl()).toBe(
      '#/i/Stat:1?q=accuracy&diffBase=Stat%3A2&diffTarget=InventoryItem%3A3',
    );
  });

  it('opens an existing item link even when only one Diff side is valid', () => {
    useExplorerStore.getState().hydrateFromHashUrl('#/?item=Stat:1&diffBase=Stat:2&diffTarget=bad');
    expect(useExplorerStore.getState().history[0]?.hash).toBe(1);
    expect(useDiffBucketStore.getState().diffTabActive).toBe(false);
  });
});
