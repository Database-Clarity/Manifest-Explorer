/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from 'vitest';
import { useDiffBucketStore } from '../diffBucket';
import { useExplorerStore } from '../explorer';

afterEach(() => {
  useExplorerStore.setState(useExplorerStore.getInitialState());
  useDiffBucketStore.getState().clearAll();
});

const SHARE_ORIGIN =
  typeof window !== 'undefined'
    ? `${window.location.origin}${window.location.pathname}`
    : '';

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

describe('archived version selection (v parameter)', () => {
  it('hydrates the version index from the root route and rebuilds it', () => {
    useExplorerStore.getState().hydrateFromHashUrl('#/?v=200');

    const state = useExplorerStore.getState();
    expect(state.selectedVersionIndex).toBe(200);
    expect(state.buildHashUrl()).toBe('#/?v=200');
    expect(state.buildTabGroupShareUrl()).toBe(`${SHARE_ORIGIN}#/?v=200`);
  });

  it('round-trips the version index through a single-item link', () => {
    useExplorerStore.getState().hydrateFromHashUrl('#/i/Stat:1?v=42');

    const state = useExplorerStore.getState();
    expect(state.selectedVersionIndex).toBe(42);
    expect(state.buildHashUrl()).toBe('#/i/Stat:1?v=42');

    useExplorerStore.getState().hydrateFromHashUrl(state.buildHashUrl());
    expect(useExplorerStore.getState().selectedVersionIndex).toBe(42);
  });

  it('round-trips the version index through a multi-tab group link', () => {
    useExplorerStore
      .getState()
      .hydrateFromHashUrl('#/t/Stat:1,InventoryItem:2?active=1&v=200');

    const state = useExplorerStore.getState();
    expect(state.selectedVersionIndex).toBe(200);
    expect(state.activeSessionIndex).toBe(1);
    expect(state.sessions).toHaveLength(2);
    expect(state.buildTabGroupShareUrl()).toBe(
      `${SHARE_ORIGIN}#/t/Stat:1,InventoryItem:2?active=1&v=200`,
    );
  });

  it('round-trips the version index alongside a search query', () => {
    useExplorerStore.getState().hydrateFromHashUrl('#/?q=gjallarhorn&v=200');

    const state = useExplorerStore.getState();
    expect(state.query).toBe('gjallarhorn');
    expect(state.selectedVersionIndex).toBe(200);
    expect(state.buildHashUrl()).toBe('#/?q=gjallarhorn&v=200');
  });

  it('keeps Live URLs byte-identical when no version is pinned', () => {
    useExplorerStore.getState().hydrateFromHashUrl('#/?item=Stat:1&q=accuracy');

    const state = useExplorerStore.getState();
    expect(state.selectedVersionIndex).toBeNull();
    expect(state.buildHashUrl()).toBe('#/i/Stat:1?q=accuracy');
    expect(state.buildTabGroupShareUrl()).toBe(`${SHARE_ORIGIN}#/t/Stat:1`);
    expect(state.buildHashUrl()).not.toContain('v=');
  });

  it('clears the pinned version when a Live link without v is opened', () => {
    useExplorerStore.getState().hydrateFromHashUrl('#/?v=200');
    useExplorerStore.getState().hydrateFromHashUrl('#/?q=following');

    expect(useExplorerStore.getState().selectedVersionIndex).toBeNull();
  });

  it('falls back to Live for invalid v values on every route', () => {
    for (const hash of [
      '#/?v=abc',
      '#/?v=-1',
      '#/?v=1.5',
      '#/?v=live',
      '#/?q=x&v=',
      '#/i/Stat:1?v=notanumber',
      '#/t/Stat:1,InventoryItem:2?active=1&v=-3',
    ]) {
      useExplorerStore.getState().hydrateFromHashUrl(hash);
      expect(useExplorerStore.getState().selectedVersionIndex).toBeNull();
    }

    useExplorerStore.getState().hydrateFromHashUrl('#/i/Stat:1?v=live');
    expect(useExplorerStore.getState().buildHashUrl()).toBe('#/i/Stat:1');
  });

  it('pins the version through the store action and optional builder overrides', () => {
    const state = useExplorerStore.getState();
    state.setSelectedVersionIndex(200);
    expect(useExplorerStore.getState().selectedVersionIndex).toBe(200);
    expect(useExplorerStore.getState().buildHashUrl()).toBe('#/?v=200');

    const builder = useExplorerStore.getState();
    expect(builder.buildHashUrl({ selectedVersionIndex: 7 })).toBe('#/?v=7');
    expect(builder.buildHashUrl({ selectedVersionIndex: null })).toBe('#/');
    expect(builder.buildTabGroupShareUrl({ selectedVersionIndex: null })).toBe(`${SHARE_ORIGIN}#/`);

    builder.setSelectedVersionIndex(null);
    expect(useExplorerStore.getState().buildHashUrl()).toBe('#/');
    expect(useExplorerStore.getState().buildHashUrl({ selectedVersionIndex: 7 })).toBe('#/?v=7');
  });

  it('keeps the pinned version across filter, query, and inspector resets', () => {
    useExplorerStore.getState().hydrateFromHashUrl('#/i/Stat:1?v=200');

    const state = useExplorerStore.getState();
    state.resetFilters();
    state.setQuery('new query');
    state.closeSession(0);
    state.closeInspector();

    expect(useExplorerStore.getState().selectedVersionIndex).toBe(200);
  });
});

describe('navigation target tab', () => {
  it('starts navigateInTab and openInNewTab on the requested tab and defaults to pretty', () => {
    useExplorerStore.getState().navigateInTab(
      { table: 'DestinyInventoryItemDefinition', hash: 1 },
      undefined,
      'overview',
    );
    expect(useExplorerStore.getState().activeTab).toBe('overview');
    expect(useExplorerStore.getState().history.at(-1)?.activeTab).toBe('overview');

    useExplorerStore.getState().navigateInTab({ table: 'DestinyInventoryItemDefinition', hash: 2 });
    expect(useExplorerStore.getState().activeTab).toBe('pretty');
    expect(useExplorerStore.getState().history.at(-1)?.activeTab).toBe('pretty');

    useExplorerStore.getState().openInNewTab(
      { table: 'DestinyInventoryItemDefinition', hash: 3 },
      true,
      undefined,
      'references',
    );
    expect(useExplorerStore.getState().activeTab).toBe('references');
    expect(useExplorerStore.getState().sessions.at(-1)?.history[0]?.activeTab).toBe('references');

    useExplorerStore.getState().openInNewTab({ table: 'DestinyInventoryItemDefinition', hash: 4 });
    expect(useExplorerStore.getState().activeTab).toBe('pretty');
    expect(useExplorerStore.getState().sessions.at(-1)?.history[0]?.activeTab).toBe('pretty');
  });
});
