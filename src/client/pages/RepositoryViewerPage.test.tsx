import type { ReactElement } from 'react';
import { cleanup, render, screen, within, fireEvent, act, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DiffFile } from '../../domain/diff/types';
import type { HeadRef } from '../../domain/git/head-ref';
import type { Note } from '../../domain/notes/types';
import type { KeyboardPlatform } from '../application/keyboard-shortcuts/keyboard-platform';
import type { AppDependencies } from '../composition/dependencies';
import { useDiffData } from '../hooks/diff/useDiffData';
import { useNotes } from '../hooks/notes/useNotes';
import { useWorkspaceActions } from '../hooks/workspace-actions/useWorkspaceActions';
import { RepositoryViewerPage } from './RepositoryViewerPage';

vi.mock('../hooks/diff/useDiffData', () => ({
  useDiffData: vi.fn(),
}));

vi.mock('../hooks/notes/useNotes', () => ({
  useNotes: vi.fn(),
}));

vi.mock('../hooks/workspace-actions/useWorkspaceActions', () => ({
  useWorkspaceActions: vi.fn(),
}));

vi.mock('../components/diff/UnifiedDiffViewer', () => ({
  UnifiedDiffViewer: ({
    blobContentReader,
    diffToolbarTarget,
    file,
    isFileNoteEditorOpen,
  }: {
    blobContentReader?: AppDependencies['blobContentReader'];
    diffToolbarTarget?: Element | null;
    file: DiffFile;
    isFileNoteEditorOpen?: boolean;
  }) => (
    <div
      data-has-blob-content-reader={blobContentReader !== undefined}
      data-has-diff-toolbar-target={diffToolbarTarget !== null && diffToolbarTarget !== undefined}
      data-testid="diff-viewer"
    >
      {file.displayPath}
      {isFileNoteEditorOpen && <span>file note editor open</span>}
    </div>
  ),
}));

function createFile(id: string, bucket: 'working' | 'staged'): DiffFile {
  return {
    id,
    bucket,
    path: `${id}.ts`,
    status: 'modified',
    kind: 'text',
    displayPath: `${id}.ts`,
    hunks: [],
  };
}

const testDependencies: AppDependencies = {
  keyboardPlatform: 'other',
  blobContentReader: {
    fetchBlobContent: vi.fn(),
  },
  diffReader: {
    fetchDiff: vi.fn(async () => ({
      metadata: {
        repoRoot: '/repo/my-app',
        revision: 'HEAD' as const,
        head: { type: 'branch' as const, name: 'main' },
      },
      workingFiles: [],
      stagedFiles: [],
    })),
  },
  fileContentReader: {
    fetchFileContent: vi.fn(),
  },
  repositoryReader: {
    fetchRepositories: vi.fn(async () => ({
      invalidRepositories: [],
      repositories: [
        {
          id: 'my-app',
          name: 'my-app',
          path: '/Users/dev/projects/my-app',
        },
      ],
    })),
    fetchRepository: vi.fn(async (repoId) => ({
      id: repoId,
      name: repoId,
      path: `/Users/dev/projects/${repoId}`,
    })),
  },
  repositoryWriter: {
    addRepository: vi.fn(async () => {}),
    removeRepository: vi.fn(async () => {}),
    reorderRepositories: vi.fn(async () => {}),
  },
  workspaceActions: {
    stageFile: vi.fn(async () => {}),
    unstageFile: vi.fn(async () => {}),
    stageAllWorkingFiles: vi.fn(async () => {}),
    unstageAllStagedFiles: vi.fn(async () => {}),
    discardWorkingFile: vi.fn(async () => {}),
    discardAllWorkingFiles: vi.fn(async () => {}),
    stageHunk: vi.fn(async () => {}),
    unstageHunk: vi.fn(async () => {}),
  },
  reviewStatusDismissals: { has: vi.fn(() => false), add: vi.fn() },
  notesGateway: {
    fetchNotes: vi.fn(async () => []),
    fetchReview: vi.fn(async () => null),
    addNote: vi.fn(),
    updateNote: vi.fn(),
    deleteNote: vi.fn(async () => {}),
    clearNotes: vi.fn(async () => {}),
    deleteStaleNotes: vi.fn(async () => 0),
    deleteReviewNotes: vi.fn(async () => 0),
  },
  repositoryChangeSource: {
    subscribe: vi.fn(() => ({ unsubscribe: vi.fn() })),
  },
};

function Page({
  onSelectRepository = vi.fn(),
  repoId = 'my-app',
  keyboardPlatform = 'other',
}: {
  onSelectRepository?: (repoId: string) => void;
  repoId?: string;
  keyboardPlatform?: KeyboardPlatform;
} = {}): ReactElement {
  return (
    <RepositoryViewerPage
      dependencies={{ ...testDependencies, keyboardPlatform }}
      repoId={repoId}
      onNavigateToRoot={vi.fn()}
      onSelectRepository={onSelectRepository}
      tabs={[]}
      onSelectTab={vi.fn()}
      onCloseTab={vi.fn()}
      onMoveTab={vi.fn()}
      onRepositoryResolved={vi.fn()}
    />
  );
}

describe('RepositoryViewerPage interactions', () => {
  const refresh = vi.fn();
  const clearNotes = vi.fn();
  const deleteStaleNotes = vi.fn();
  const stageFile = vi.fn(async () => {});
  const unstageFile = vi.fn(async () => {});
  const stageAllWorkingFiles = vi.fn(async () => {});
  const unstageAllStagedFiles = vi.fn(async () => {});
  const discardWorkingFile = vi.fn(async () => {});
  const discardAllWorkingFiles = vi.fn(async () => {});
  let diffState: {
    repoRoot: string | null;
    head: HeadRef | null;
    workingFiles: DiffFile[];
    stagedFiles: DiffFile[];
    loading: boolean;
    initialized: boolean;
    error: string | null;
    refresh: typeof refresh;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    diffState = {
      repoRoot: '/Users/dev/projects/my-app',
      head: { type: 'branch', name: 'main' },
      workingFiles: [
        createFile('a', 'working'),
        createFile('b', 'working'),
        createFile('c', 'working'),
      ],
      stagedFiles: [createFile('s', 'staged')],
      loading: false,
      initialized: true,
      error: null,
      refresh,
    };

    vi.mocked(useDiffData).mockImplementation(() => diffState);
    vi.mocked(useNotes).mockReturnValue({
      review: null,
      reviewStatusDismissed: false,
      dismissReviewStatus: vi.fn(),
      notes: [],
      addNote: vi.fn(),
      updateNote: vi.fn(),
      deleteNote: vi.fn(),
      clearNotes,
      deleteStaleNotes,
      deleteReviewNotes: vi.fn(),
      refetchNotes: vi.fn(async () => {}),
      mutating: false,
      error: null,
    });
    vi.mocked(useWorkspaceActions).mockReturnValue({
      stageFile,
      unstageFile,
      stageAllWorkingFiles,
      unstageAllStagedFiles,
      discardWorkingFile,
      discardAllWorkingFiles,
      stageHunk: vi.fn(),
      unstageHunk: vi.fn(),
      acting: false,
      error: null,
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('opens the diff on single click without activating', async () => {
    // Given: the app is rendered with working and staged file lists
    const user = userEvent.setup();
    render(<Page />);

    // When: the user single-clicks a working file
    await user.click(screen.getByRole('option', { name: 'b.tsM' }));

    // Then: the diff viewer shows the file but no stage action is triggered
    expect(stageFile).not.toHaveBeenCalled();
    expect(screen.getByTestId('diff-viewer').textContent).toBe('b.ts');
  });

  it('renders the selected file path in the diff header through FilePathLabel', async () => {
    // Given: the app is rendered with a nested working file
    const user = userEvent.setup();
    diffState.workingFiles = [
      {
        ...createFile('nested', 'working'),
        path: 'src/client/components/file-path/FilePathLabel.tsx',
        displayPath: 'src/client/components/file-path/FilePathLabel.tsx',
      },
    ];
    render(<Page />);

    // When: the file is selected
    await user.click(
      screen.getByRole('option', { name: 'src/client/components/file-path/FilePathLabel.tsxM' }),
    );

    // Then: the header path comes from FilePathLabel, so it abbreviates and
    // shows a hover tooltip on narrow headers. jsdom reports every width as 0,
    // which counts as fitting, so the complete path is rendered here.
    const headerPath = document.querySelector('.diff-header .file-path-label-visible');
    expect(headerPath?.textContent).toBe('src/client/components/file-path/FilePathLabel.tsx');
  });

  it('passes the repoId prop through repository-scoped hooks', () => {
    // Given: the page is rendered for a specific repoId
    render(<Page />);

    // Then: the hooks receive the repoId
    expect(useDiffData).toHaveBeenCalledWith(testDependencies.diffReader, 'my-app');
    expect(useWorkspaceActions).toHaveBeenCalledWith(
      testDependencies.workspaceActions,
      'my-app',
      expect.any(Function),
    );
  });

  it('passes Markdown preview dependencies and the diff toolbar target to the viewer', async () => {
    // Given
    const user = userEvent.setup();
    render(<Page />);

    // When
    await user.click(screen.getByRole('option', { name: 'b.tsM' }));

    // Then
    await waitFor(() => {
      expect(screen.getByTestId('diff-viewer').dataset.hasDiffToolbarTarget).toBe('true');
    });
    expect(screen.getByTestId('diff-viewer').dataset.hasBlobContentReader).toBe('true');
  });

  it('stages on double click from the working list', async () => {
    // Given: the app is rendered with a working file
    const user = userEvent.setup();
    render(<Page />);

    // When: the user double-clicks a working file
    await user.click(screen.getByRole('option', { name: 'b.tsM' }));
    await user.dblClick(screen.getByRole('option', { name: 'b.tsM' }));

    // Then: stageFile is called with the file's path
    expect(stageFile).toHaveBeenCalledWith('b.ts');
  });

  it('unstages on Enter from the staged list', async () => {
    // Given: a staged file is selected and the listbox has focus
    const user = userEvent.setup();
    render(<Page />);

    await user.click(screen.getByRole('option', { name: 's.tsM' }));
    const stagedList = screen.getAllByRole('listbox', { name: 'Changed files' })[1];
    stagedList.focus();

    // When: the user presses Enter
    await user.keyboard('{Enter}');

    // Then: unstageFile is called
    expect(unstageFile).toHaveBeenCalledWith('s.ts');
  });

  it('shows Discard button only for working pane selection', async () => {
    // Given: app is rendered
    const user = userEvent.setup();
    render(<Page />);

    // When: selecting a working file
    await user.click(screen.getByRole('option', { name: 'b.tsM' }));

    // Then: Discard is visible
    expect(screen.getByRole('button', { name: 'Discard' })).toBeDefined();

    // When: selecting a staged file
    await user.click(screen.getByRole('option', { name: 's.tsM' }));

    // Then: Discard is hidden
    expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull();
  });

  it('opens the file note editor from the selected file header action', async () => {
    // Given: a working file is selected
    const user = userEvent.setup();
    render(<Page />);
    await user.click(screen.getByRole('option', { name: 'b.tsM' }));

    // When: Add Note is clicked
    await user.click(screen.getByRole('button', { name: 'Add Note' }));

    // Then: the editor is open
    expect(screen.getByText('file note editor open')).toBeDefined();
  });

  it('hides Add Note when the selected file is a submodule', async () => {
    // Given: the working pane contains a submodule entry
    const user = userEvent.setup();
    diffState.workingFiles = [
      {
        id: 'vendor-lib',
        bucket: 'working',
        path: 'vendor/lib',
        status: 'submodule',
        kind: 'submodule',
        displayPath: 'vendor/lib',
        hunks: [],
      },
    ];
    render(<Page />);

    // When: the submodule is selected
    await user.click(screen.getByRole('option', { name: /vendor\/lib/ }));

    // Then: notes cannot be attached to submodules, so the action is hidden
    // while other file actions remain available
    expect(screen.queryByRole('button', { name: 'Add Note' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Stage file' })).toBeDefined();
  });

  it('hides an open file note editor when the same fileId resolves to a submodule in the other pane', async () => {
    // Given: a type transition leaves the same path (same DiffFile.id) as a
    // text file in working and a submodule in staged
    const user = userEvent.setup();
    diffState.workingFiles = [createFile('x', 'working')];
    diffState.stagedFiles = [
      {
        id: 'x',
        bucket: 'staged',
        path: 'x.ts',
        status: 'submodule',
        kind: 'submodule',
        displayPath: 'x.ts',
        hunks: [],
      },
    ];
    render(<Page />);

    // When: the editor is opened on the eligible working entry
    await user.click(within(screen.getAllByRole('listbox')[0]).getByRole('option'));
    await user.click(screen.getByRole('button', { name: 'Add Note' }));
    expect(screen.getByText('file note editor open')).toBeDefined();

    // When: the same-id submodule entry is selected in the staged pane
    await user.click(within(screen.getAllByRole('listbox')[1]).getByRole('option'));

    // Then: the editor is not rendered on a file that cannot take notes
    // (the fileId-keyed editor state alone would keep it open)
    expect(screen.queryByText('file note editor open')).toBeNull();
  });

  it('closes the file note editor when the selected file changes', async () => {
    // Given: the file note editor is open
    const user = userEvent.setup();
    render(<Page />);
    await user.click(screen.getByRole('option', { name: 'b.tsM' }));
    await user.click(screen.getByRole('button', { name: 'Add Note' }));
    expect(screen.getByText('file note editor open')).toBeDefined();

    // When: another file is selected
    await user.click(screen.getByRole('option', { name: 'c.tsM' }));

    // Then: the editor closes
    expect(screen.queryByText('file note editor open')).toBeNull();
  });

  it('calls discardWorkingFile after confirming the modal when Discard is clicked from working pane', async () => {
    // Given: app with a selected working file
    const user = userEvent.setup();
    render(<Page />);
    await user.click(screen.getByRole('option', { name: 'b.tsM' }));

    // When: Discard is clicked and confirmed
    await user.click(screen.getByRole('button', { name: 'Discard' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Discard' }));

    // Then: discard action is sent
    expect(discardWorkingFile).toHaveBeenCalledWith('b.ts');
  });

  it('renders pane footer bulk action buttons', () => {
    // Given/When: app is rendered
    render(<Page />);

    // Then: bulk actions are available
    expect(screen.getByRole('button', { name: 'Stage All' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Discard All' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Unstage All' })).toBeDefined();
  });

  it('calls stageAllWorkingFiles when Stage All is clicked', async () => {
    // Given: app is rendered
    const user = userEvent.setup();
    render(<Page />);

    // When: Stage All is clicked
    await user.click(screen.getByRole('button', { name: 'Stage All' }));

    // Then
    expect(stageAllWorkingFiles).toHaveBeenCalled();
  });

  it('calls unstageAllStagedFiles when Unstage All is clicked', async () => {
    // Given: app is rendered
    const user = userEvent.setup();
    render(<Page />);

    // When: Unstage All is clicked
    await user.click(screen.getByRole('button', { name: 'Unstage All' }));

    // Then
    expect(unstageAllStagedFiles).toHaveBeenCalled();
  });

  it('shows confirmation modal and discards all files on confirm', async () => {
    // Given: app is rendered
    const user = userEvent.setup();
    render(<Page />);

    // When: Discard All is clicked and confirmed
    await user.click(screen.getByRole('button', { name: 'Discard All' }));
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Discard' }));

    // Then
    expect(discardAllWorkingFiles).toHaveBeenCalled();
  });

  it('does not discard all working files when modal is cancelled', async () => {
    // Given: app is rendered
    const user = userEvent.setup();
    render(<Page />);

    // When: Discard All is clicked but cancelled
    await user.click(screen.getByRole('button', { name: 'Discard All' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));

    // Then
    expect(discardAllWorkingFiles).not.toHaveBeenCalled();
  });

  it('shows confirmation modal with file name and discards the file on confirm', async () => {
    // Given: a working file is selected
    const user = userEvent.setup();
    render(<Page />);
    await user.click(screen.getByRole('option', { name: 'a.tsM' }));

    // When: Discard is clicked and confirmed
    await user.click(screen.getByRole('button', { name: 'Discard' }));
    const dialog = screen.getByRole('dialog');
    within(dialog).getByText(/a\.ts/);
    await user.click(within(dialog).getByRole('button', { name: 'Discard' }));

    // Then
    expect(discardWorkingFile).toHaveBeenCalled();
  });

  it('disables pane footer bulk action buttons when their panes are empty', () => {
    // Given: panes are empty
    diffState.workingFiles = [];
    diffState.stagedFiles = [];

    // When
    render(<Page />);

    // Then
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Stage All' }).disabled).toBe(
      true,
    );
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Discard All' }).disabled).toBe(
      true,
    );
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Unstage All' }).disabled).toBe(
      true,
    );
  });

  it('disables pane footer bulk action buttons while an action is running', () => {
    // Given: an action is running
    vi.mocked(useWorkspaceActions).mockReturnValue({
      stageFile,
      unstageFile,
      stageAllWorkingFiles,
      unstageAllStagedFiles,
      discardWorkingFile,
      discardAllWorkingFiles,
      stageHunk: vi.fn(),
      unstageHunk: vi.fn(),
      acting: true,
      error: null,
    });

    // When
    render(<Page />);

    // Then
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Stage All' }).disabled).toBe(
      true,
    );
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Discard All' }).disabled).toBe(
      true,
    );
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Unstage All' }).disabled).toBe(
      true,
    );
  });

  it('moves from the last working file to the first staged file with ArrowDown', async () => {
    // Given: the last working file is selected
    const user = userEvent.setup();
    render(<Page />);

    await user.click(screen.getByRole('option', { name: 'c.tsM' }));
    const workingList = screen.getAllByRole('listbox', { name: 'Changed files' })[0];
    workingList.focus();

    // When: the user presses ArrowDown
    await user.keyboard('{ArrowDown}');

    // Then: selection crosses into the staged pane
    expect(screen.getByTestId('diff-viewer').textContent).toBe('s.ts');
  });

  it('moves from the first staged file to the last working file with ArrowUp', async () => {
    // Given: the first staged file is selected
    const user = userEvent.setup();
    render(<Page />);

    await user.click(screen.getByRole('option', { name: 's.tsM' }));
    const stagedList = screen.getAllByRole('listbox', { name: 'Changed files' })[1];
    stagedList.focus();

    // When: the user presses ArrowUp
    await user.keyboard('{ArrowUp}');

    // Then: selection crosses back into the working pane
    expect(screen.getByTestId('diff-viewer').textContent).toBe('c.ts');
  });

  it('renders resize splitters for sidebar and stacked panes', () => {
    // Given/When: the app is rendered
    render(<Page />);

    // Then: splitters are present
    const verticalSplitter = screen.getByRole('separator', {
      name: 'Resize sidebar and diff panes',
    });
    const horizontalSplitter = screen.getByRole('separator', {
      name: 'Resize Working and Staged panes',
    });

    expect(verticalSplitter).toBeDefined();
    expect(horizontalSplitter).toBeDefined();
  });

  it('toggles the file list pane from the diff header', async () => {
    // Given: the app is rendered with a selected file
    const user = userEvent.setup();
    render(<Page />);
    await user.click(screen.getByRole('option', { name: 'b.tsM' }));

    // Then: the file list pane and hide action are visible
    expect(screen.getAllByRole('listbox', { name: 'Changed files' })).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Hide file list' })).toBeDefined();
    expect(screen.getByRole('separator', { name: 'Resize sidebar and diff panes' })).toBeDefined();

    // When: the file list is hidden
    await user.click(screen.getByRole('button', { name: 'Hide file list' }));

    // Then: the left pane is removed, the selected diff remains, and the show action appears
    expect(screen.queryAllByRole('listbox', { name: 'Changed files' })).toHaveLength(0);
    expect(screen.queryByRole('separator', { name: 'Resize sidebar and diff panes' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Show file list' })).toBeDefined();
    expect(screen.getByTestId('diff-viewer').textContent).toBe('b.ts');

    // When: the file list is shown again
    await user.click(screen.getByRole('button', { name: 'Show file list' }));

    // Then: the left pane and splitter return
    expect(screen.getAllByRole('listbox', { name: 'Changed files' })).toHaveLength(2);
    expect(screen.getByRole('separator', { name: 'Resize sidebar and diff panes' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Hide file list' })).toBeDefined();
  });

  it.each([
    ['mac', { metaKey: true }, '⌘B', '⌥⌘B', 'Meta'],
    ['other', { ctrlKey: true }, 'Ctrl+B', 'Ctrl+Alt+B', 'Control'],
  ] as const)(
    'toggles independent panes and exposes shortcuts on %s',
    async (platform, modifiers, fileLabel, sidebarLabel, ariaMod) => {
      // Given
      render(<Page keyboardPlatform={platform} />);
      const fileButton = screen.getByRole('button', { name: 'Hide file list' });
      const sidebarButton = screen.getByRole('button', { name: 'Open repository sidebar' });
      expect(fileButton.title).toBe(`Hide file list (${fileLabel})`);
      expect(fileButton.getAttribute('aria-keyshortcuts')).toBe(`${ariaMod}+B`);
      expect(sidebarButton.title).toBe(`Open repository sidebar (${sidebarLabel})`);
      expect(sidebarButton.getAttribute('aria-keyshortcuts')).toBe(`${ariaMod}+Alt+B`);

      // When
      fireEvent.keyDown(document, { code: 'KeyB', ...modifiers });

      // Then: only the file list changes, and its definition remains available for reopening
      expect(screen.queryAllByRole('listbox', { name: 'Changed files' })).toHaveLength(0);
      expect(screen.getByRole('button', { name: 'Show file list' }).title).toBe(
        `Show file list (${fileLabel})`,
      );
      expect(screen.queryByRole('complementary', { name: 'Repository list' })).toBeNull();

      // When: Option may change the reported character on macOS
      fireEvent.keyDown(document, { code: 'KeyB', key: '∫', altKey: true, ...modifiers });

      // Then: the repository sidebar opens without changing the file list
      expect(await screen.findByRole('complementary', { name: 'Repository list' })).toBeDefined();
      expect(screen.getByRole('button', { name: 'Close repository sidebar' }).title).toBe(
        `Close repository sidebar (${sidebarLabel})`,
      );
      expect(screen.queryAllByRole('listbox', { name: 'Changed files' })).toHaveLength(0);

      // When: close the sidebar while its filter input is focused, and restore the file list
      const filter = screen.getByRole('textbox', { name: 'Filter repositories' });
      filter.focus();
      fireEvent.keyDown(filter, { code: 'KeyB', altKey: true, ...modifiers });
      fireEvent.keyDown(document, { code: 'KeyB', ...modifiers });

      // Then
      expect(screen.queryByRole('complementary', { name: 'Repository list' })).toBeNull();
      expect(screen.getAllByRole('listbox', { name: 'Changed files' })).toHaveLength(2);
    },
  );

  it.each([
    [
      'View Notes (0)',
      'mac',
      { metaKey: true },
      () => screen.getByRole('dialog', { name: 'Your Notes (0)' }),
      'Close',
    ],
    ['Discard All', 'mac', { metaKey: true }, () => screen.getByRole('dialog'), 'Cancel'],
    [
      'View Notes (0)',
      'other',
      { ctrlKey: true },
      () => screen.getByRole('dialog', { name: 'Your Notes (0)' }),
      'Close',
    ],
    ['Discard All', 'other', { ctrlKey: true }, () => screen.getByRole('dialog'), 'Cancel'],
  ] as const)(
    'suspends background shortcuts while %s is open on %s',
    async (openLabel, platform, modifiers, getOverlay, closeLabel) => {
      // Given
      const user = userEvent.setup();
      render(<Page keyboardPlatform={platform} />);
      await user.click(screen.getByRole('button', { name: openLabel }));
      const overlay = getOverlay();

      // When
      fireEvent.keyDown(document, { code: 'KeyB', ...modifiers });
      fireEvent.keyDown(overlay, { code: 'KeyB', altKey: true, ...modifiers });

      // Then: neither background pane changes while the overlay is present
      expect(screen.getAllByRole('listbox', { name: 'Changed files' })).toHaveLength(2);
      expect(screen.getByRole('button', { name: 'Hide file list' })).toBeDefined();
      expect(screen.queryByRole('complementary', { name: 'Repository list' })).toBeNull();
      expect(overlay.isConnected).toBe(true);

      // When: dismiss without confirming a destructive action, then retry both shortcuts
      await user.click(
        within(overlay).getByRole('button', {
          name: closeLabel,
        }),
      );
      fireEvent.keyDown(document, { code: 'KeyB', ...modifiers });
      fireEvent.keyDown(document, { code: 'KeyB', altKey: true, ...modifiers });

      // Then
      expect(overlay.isConnected).toBe(false);
      expect(screen.getByRole('button', { name: 'Show file list' })).toBeDefined();
      expect(await screen.findByRole('complementary', { name: 'Repository list' })).toBeDefined();
    },
  );

  describe.each(['mac', 'other'] as const)('repository filter shortcut on %s', (platform) => {
    function dispatchSlash(): KeyboardEvent {
      const event = new KeyboardEvent('keydown', { key: '/', cancelable: true });
      fireEvent(document, event);
      return event;
    }

    it('focuses and selects the sidebar filter value', async () => {
      // Given
      const user = userEvent.setup();
      render(<Page keyboardPlatform={platform} />);
      await user.click(screen.getByRole('button', { name: 'Open repository sidebar' }));
      const input = await screen.findByRole<HTMLInputElement>('textbox', {
        name: 'Filter repositories',
      });
      await user.type(input, 'app');
      input.blur();

      // When
      fireEvent.keyDown(document, { key: '/', code: 'Digit7', shiftKey: true });

      // Then
      expect(document.activeElement).toBe(input);
      expect(input.selectionStart).toBe(0);
      expect(input.selectionEnd).toBe(3);
    });

    it('ignores slash while the sidebar is closed', async () => {
      // Given / When
      const user = userEvent.setup();
      render(<Page keyboardPlatform={platform} />);
      const beforeOpening = dispatchSlash();

      await user.click(screen.getByRole('button', { name: 'Open repository sidebar' }));
      await screen.findByRole('textbox', { name: 'Filter repositories' });
      await user.click(screen.getByRole('button', { name: 'Close repository sidebar' }));
      const afterClosing = dispatchSlash();

      // Then
      expect(beforeOpening.defaultPrevented).toBe(false);
      expect(afterClosing.defaultPrevented).toBe(false);
    });

    it.each([
      { overlay: 'Notes', openLabel: 'View Notes (0)', closeLabel: 'Close' },
      { overlay: 'Discard All', openLabel: 'Discard All', closeLabel: 'Cancel' },
    ])('suspends under $overlay and resumes after closing', async ({ openLabel, closeLabel }) => {
      // Given
      const user = userEvent.setup();
      render(<Page keyboardPlatform={platform} />);
      await user.click(screen.getByRole('button', { name: 'Open repository sidebar' }));
      const input = await screen.findByRole('textbox', { name: 'Filter repositories' });
      await user.click(screen.getByRole('button', { name: openLabel }));

      // When
      const blocked = dispatchSlash();

      // Then
      expect(document.activeElement).not.toBe(input);
      expect(blocked.defaultPrevented).toBe(false);

      // When
      await user.click(screen.getByRole('button', { name: closeLabel }));
      input.blur();
      dispatchSlash();

      // Then
      expect(document.activeElement).toBe(input);
    });
  });

  it('registers shortcuts once after switching repositories and remounting', () => {
    // Given: switching repositories remounts the workspace
    const { rerender, unmount } = render(<Page />);
    rerender(<Page repoId="other-app" />);

    // When
    fireEvent.keyDown(document, { code: 'KeyB', ctrlKey: true });

    // Then: a single press performs one toggle
    expect(screen.getByRole('button', { name: 'Show file list' })).toBeDefined();

    // When: the page is removed and opened again
    unmount();
    const event = new KeyboardEvent('keydown', { code: 'KeyB', ctrlKey: true, cancelable: true });
    document.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    render(<Page />);
    fireEvent.keyDown(document, { code: 'KeyB', ctrlKey: true });

    // Then
    expect(screen.getByRole('button', { name: 'Show file list' })).toBeDefined();
  });

  it('renders selected repository name in the header with absolute path tooltip', async () => {
    // Given: repository list data
    vi.mocked(testDependencies.repositoryReader.fetchRepository).mockResolvedValueOnce({
      id: 'demo-repo',
      name: 'demo-repo',
      path: '/absolute/path/to/demo-repo',
    });

    // When: the app is rendered
    render(<Page repoId="demo-repo" />);

    // Then: repository name and tooltip are shown
    const repositoryName = await screen.findByText('demo-repo');
    expect(repositoryName).toBeDefined();
    expect(repositoryName.getAttribute('title')).toBe('/absolute/path/to/demo-repo');
    expect(testDependencies.repositoryReader.fetchRepository).toHaveBeenCalledWith('demo-repo');
  });

  it('renders the branch from the diff read in the header', async () => {
    // Given: the diff read reports the checked-out branch
    diffState.head = { type: 'branch', name: 'feature/add-branch-label' };

    // When
    render(<Page repoId="demo-repo" />);

    // Then
    const branchLabel = await screen.findByTitle('Branch: feature/add-branch-label');
    expect(branchLabel.textContent).toBe('feature/add-branch-label');
  });

  it('omits the branch label when the diff read could not report HEAD', async () => {
    // Given: Git failed to resolve HEAD, so there is nothing trustworthy to show
    diffState.head = { type: 'unknown' };

    // When
    const { container } = render(<Page repoId="demo-repo" />);

    // Then
    await screen.findByText('demo-repo');
    expect(container.querySelector('.app-branch-name')).toBeNull();
  });

  it('fetches and renders repository metadata on direct route loads', async () => {
    // Given: direct route load
    vi.mocked(testDependencies.repositoryReader.fetchRepository).mockResolvedValueOnce({
      id: 'demo-repo',
      name: 'demo-repo',
      path: '/absolute/path/to/demo-repo',
    });

    // When: the app is rendered
    render(<Page repoId="demo-repo" />);

    // Then: metadata is rendered
    const repositoryName = await screen.findByText('demo-repo');
    expect(repositoryName.getAttribute('title')).toBe('/absolute/path/to/demo-repo');
    expect(testDependencies.repositoryReader.fetchRepositories).not.toHaveBeenCalled();
    expect(testDependencies.repositoryReader.fetchRepository).toHaveBeenCalledWith('demo-repo');
  });

  it('keeps the repository sidebar closed on initial render', () => {
    // Given / When
    render(<Page />);

    // Then
    expect(screen.queryByRole('complementary', { name: 'Repository list' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Open repository sidebar' })).toBeDefined();
    expect(testDependencies.repositoryReader.fetchRepositories).not.toHaveBeenCalled();
  });

  it('opens and closes the repository sidebar from the header toggle', async () => {
    // Given
    const user = userEvent.setup();
    render(<Page />);

    // When
    await user.click(screen.getByRole('button', { name: 'Open repository sidebar' }));

    // Then
    expect(await screen.findByRole('complementary', { name: 'Repository list' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Close repository sidebar' })).toBeDefined();
    expect(testDependencies.repositoryReader.fetchRepositories).toHaveBeenCalled();

    // When
    await user.click(screen.getByRole('button', { name: 'Close repository sidebar' }));

    // Then
    expect(screen.queryByRole('complementary', { name: 'Repository list' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Open repository sidebar' })).toBeDefined();
  });

  it('resets the repository filter after the sidebar is closed', async () => {
    // Given
    const user = userEvent.setup();
    render(<Page />);
    await user.click(screen.getByRole('button', { name: 'Open repository sidebar' }));
    const filterInput = await screen.findByRole('textbox', { name: 'Filter repositories' });
    await user.type(filterInput, 'missing');
    expect(screen.getByText('No repositories match "missing".')).toBeDefined();

    // When
    await user.click(screen.getByRole('button', { name: 'Close repository sidebar' }));
    await user.click(screen.getByRole('button', { name: 'Open repository sidebar' }));

    // Then
    expect(await screen.findByRole('textbox', { name: 'Filter repositories' })).toHaveProperty(
      'value',
      '',
    );
    expect(screen.getByRole('button', { name: /my-app/ })).toBeDefined();
  });

  it('selects another repository from the sidebar and closes it', async () => {
    // Given
    const user = userEvent.setup();
    const onSelectRepository = vi.fn();
    vi.mocked(testDependencies.repositoryReader.fetchRepositories).mockResolvedValueOnce({
      invalidRepositories: [
        {
          id: 'invalid-repo',
          name: 'invalid-repo',
          path: '/Users/dev/projects/invalid-repo',
          reason: 'Repository path does not exist.',
        },
      ],
      repositories: [
        {
          id: 'my-app',
          name: 'my-app',
          path: '/Users/dev/projects/my-app',
        },
        {
          id: 'other-app',
          name: 'other-app',
          path: '/Users/dev/projects/other-app',
        },
      ],
    });
    render(<Page onSelectRepository={onSelectRepository} />);

    // When
    await user.click(screen.getByRole('button', { name: 'Open repository sidebar' }));
    await user.click(await screen.findByRole('button', { name: /other-app/ }));

    // Then
    expect(onSelectRepository).toHaveBeenCalledWith('other-app');
    expect(screen.queryByRole('complementary', { name: 'Repository list' })).toBeNull();
    expect(screen.queryByText('invalid-repo')).toBeNull();
  });
});

describe('RepositoryViewerPage Notes Interactions', () => {
  const refresh = vi.fn();
  const clearNotes = vi.fn();
  const deleteStaleNotes = vi.fn();
  const originalClipboard = navigator.clipboard;

  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: vi.fn().mockResolvedValue(undefined),
      },
      writable: true,
      configurable: true,
    });
    vi.mocked(useDiffData).mockReturnValue({
      repoRoot: '/Users/dev/projects/my-app',
      head: { type: 'branch', name: 'main' },
      workingFiles: [],
      stagedFiles: [],
      loading: false,
      initialized: true,
      error: null,
      refresh,
    });
    vi.mocked(useWorkspaceActions).mockReturnValue({
      stageFile: vi.fn(),
      unstageFile: vi.fn(),
      stageAllWorkingFiles: vi.fn(),
      unstageAllStagedFiles: vi.fn(),
      discardWorkingFile: vi.fn(),
      discardAllWorkingFiles: vi.fn(),
      stageHunk: vi.fn(),
      unstageHunk: vi.fn(),
      acting: false,
      error: null,
    });
  });

  afterEach(() => {
    cleanup();
    if (originalClipboard) {
      Object.defineProperty(navigator, 'clipboard', {
        value: originalClipboard,
        writable: true,
        configurable: true,
      });
    } else {
      // @ts-expect-error: cleanup requires deletion of mocked property
      delete navigator.clipboard;
    }
  });

  it('renders the Notes button when there are no notes', () => {
    // Given: an empty notes list
    vi.mocked(useNotes).mockReturnValue({
      review: null,
      reviewStatusDismissed: false,
      dismissReviewStatus: vi.fn(),
      notes: [],
      addNote: vi.fn(),
      updateNote: vi.fn(),
      deleteNote: vi.fn(),
      clearNotes,
      deleteStaleNotes,
      deleteReviewNotes: vi.fn(),
      refetchNotes: vi.fn(async () => {}),
      mutating: false,
      error: null,
    });

    // When: the app is rendered
    render(<Page />);

    // Then: the empty modal remains reachable for creating the first note
    expect(screen.getByRole('button', { name: 'View Notes (0)' })).toBeDefined();
  });

  it('creates the first file note from the empty Notes modal', async () => {
    // Given: no notes exist yet
    const addNote = vi.fn(async () => {});
    vi.mocked(useNotes).mockReturnValue({
      review: null,
      reviewStatusDismissed: false,
      dismissReviewStatus: vi.fn(),
      notes: [],
      addNote,
      updateNote: vi.fn(),
      deleteNote: vi.fn(),
      clearNotes,
      deleteStaleNotes,
      deleteReviewNotes: vi.fn(),
      refetchNotes: vi.fn(async () => {}),
      mutating: false,
      error: null,
    });
    const user = userEvent.setup();
    render(<Page />);

    // When: a path and comment are submitted from the modal
    await user.click(screen.getByRole('button', { name: 'View Notes (0)' }));
    await user.type(screen.getByRole('textbox', { name: 'File path' }), 'src/unchanged.ts');
    await user.type(screen.getByRole('textbox', { name: 'Note body' }), 'Update this caller.');
    await user.click(screen.getByRole('button', { name: 'Add note' }));

    // Then: the existing gateway-facing mutation receives a file target
    expect(addNote).toHaveBeenCalledWith(
      { kind: 'file', path: 'src/unchanged.ts' },
      'Update this caller.',
    );
  });

  it('toggles the NotesListModal on button click', async () => {
    // Given: one note is available
    vi.mocked(useNotes).mockReturnValue({
      review: { reviewId: 'r1', round: 1, verdict: 'comment', state: 'awaiting-review' },
      reviewStatusDismissed: false,
      dismissReviewStatus: vi.fn(),
      notes: [
        {
          id: 'n1',
          kind: 'line',
          path: 'f1',
          startLine: 1,
          endLine: 1,
          bucket: 'working',
          body: 'hello note',
          createdAt: 100,
          staleness: { kind: 'live' },
        },
      ],
      addNote: vi.fn(),
      updateNote: vi.fn(),
      deleteNote: vi.fn(),
      clearNotes,
      deleteStaleNotes,
      deleteReviewNotes: vi.fn(),
      refetchNotes: vi.fn(async () => {}),
      mutating: false,
      error: null,
    });

    const user = userEvent.setup();
    render(<Page />);

    // Then: modal is not open yet
    expect(screen.queryByText('Your Notes (1)')).toBeNull();

    // When: View Notes button is clicked
    await user.click(screen.getByRole('button', { name: 'View Notes (1)' }));

    // Then: modal is visible
    expect(screen.getByText('Your Notes (1)')).toBeDefined();
    expect(screen.getByText(/Round 1.*Awaiting review/)).toBeDefined();
    expect(
      screen.getByRole('dialog', { name: 'Your Notes (1)' }).closest('.app-main'),
    ).not.toBeNull();

    // When: close button clicked
    await user.click(screen.getByRole('button', { name: 'Close' }));

    // Then: modal is hidden
    expect(screen.queryByText('Your Notes (1)')).toBeNull();
  });

  it("selects the note's file and closes the modal when its location is clicked", async () => {
    // Given: a working file matching the note's path is available in the diff
    vi.mocked(useDiffData).mockReturnValue({
      repoRoot: '/Users/dev/projects/my-app',
      head: { type: 'branch', name: 'main' },
      workingFiles: [createFile('f1', 'working')],
      stagedFiles: [],
      loading: false,
      initialized: true,
      error: null,
      refresh,
    });
    vi.mocked(useNotes).mockReturnValue({
      review: null,
      reviewStatusDismissed: false,
      dismissReviewStatus: vi.fn(),
      notes: [
        {
          id: 'n1',
          kind: 'line',
          path: 'f1.ts',
          startLine: 1,
          endLine: 1,
          bucket: 'working',
          body: 'hello note',
          createdAt: 100,
          staleness: { kind: 'live' },
        },
      ],
      addNote: vi.fn(),
      updateNote: vi.fn(),
      deleteNote: vi.fn(),
      clearNotes,
      deleteStaleNotes,
      deleteReviewNotes: vi.fn(),
      refetchNotes: vi.fn(async () => {}),
      mutating: false,
      error: null,
    });

    const user = userEvent.setup();
    render(<Page />);

    // When: the notes modal is opened and the note's location is clicked
    await user.click(screen.getByRole('button', { name: 'View Notes (1)' }));
    await user.click(screen.getByRole('button', { name: 'f1.ts#L1' }));

    // Then: the modal closes and the main pane shows the note's file
    expect(screen.queryByText('Your Notes (1)')).toBeNull();
    expect(within(screen.getByTestId('diff-viewer')).getByText('f1.ts')).toBeDefined();
  });

  it('does not render a location button for a note outside the current diff', async () => {
    // Given: the note targets a tracked file that is absent from both panes
    vi.mocked(useNotes).mockReturnValue({
      review: null,
      reviewStatusDismissed: false,
      dismissReviewStatus: vi.fn(),
      notes: [
        {
          id: 'outside',
          kind: 'file',
          path: 'src/unchanged.ts',
          body: 'Update this caller.',
          createdAt: 100,
          staleness: { kind: 'live' },
        },
      ],
      addNote: vi.fn(),
      updateNote: vi.fn(),
      deleteNote: vi.fn(),
      clearNotes,
      deleteStaleNotes,
      deleteReviewNotes: vi.fn(),
      refetchNotes: vi.fn(async () => {}),
      mutating: false,
      error: null,
    });
    const user = userEvent.setup();
    render(<Page />);

    // When: the Notes modal is opened
    await user.click(screen.getByRole('button', { name: 'View Notes (1)' }));

    // Then: the location is readable but cannot trigger a no-op navigation
    expect(screen.getByText('src/unchanged.ts')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'src/unchanged.ts' })).toBeNull();
  });

  it('keeps the modal open when all notes are deleted', async () => {
    // Given: one note is available
    vi.mocked(useNotes).mockReturnValue({
      review: null,
      reviewStatusDismissed: false,
      dismissReviewStatus: vi.fn(),
      notes: [
        {
          id: 'n1',
          kind: 'line',
          path: 'f1',
          startLine: 1,
          endLine: 1,
          bucket: 'working',
          body: 'hello note',
          createdAt: 100,
          staleness: { kind: 'live' },
        },
      ],
      addNote: vi.fn(),
      updateNote: vi.fn(),
      deleteNote: vi.fn(),
      clearNotes,
      deleteStaleNotes,
      deleteReviewNotes: vi.fn(),
      refetchNotes: vi.fn(async () => {}),
      mutating: false,
      error: null,
    });

    const user = userEvent.setup();
    const { rerender } = render(<Page />);

    // When: clicked to open
    await user.click(screen.getByRole('button', { name: 'View Notes (1)' }));

    // Then: modal is visible
    expect(screen.getByText('Your Notes (1)')).toBeDefined();

    // When: all notes are deleted
    vi.mocked(useNotes).mockReturnValue({
      review: null,
      reviewStatusDismissed: false,
      dismissReviewStatus: vi.fn(),
      notes: [],
      addNote: vi.fn(),
      updateNote: vi.fn(),
      deleteNote: vi.fn(),
      clearNotes,
      deleteStaleNotes,
      deleteReviewNotes: vi.fn(),
      refetchNotes: vi.fn(async () => {}),
      mutating: false,
      error: null,
    });
    rerender(<Page />);

    // Then: the empty state and creation form remain available
    expect(screen.getByText('Your Notes (0)')).toBeDefined();
    expect(screen.getByText('No notes yet.')).toBeDefined();
    expect(screen.getByRole('form', { name: 'Add file note' })).toBeDefined();
    expect(screen.queryByText('Your Notes (1)')).toBeNull();
  });

  it('resets the Notes modal and its draft when the repository changes', async () => {
    // Given: an empty Notes modal with an unfinished draft in repository A
    vi.mocked(useNotes).mockReturnValue({
      review: null,
      reviewStatusDismissed: false,
      dismissReviewStatus: vi.fn(),
      notes: [],
      addNote: vi.fn(),
      updateNote: vi.fn(),
      deleteNote: vi.fn(),
      clearNotes,
      deleteStaleNotes,
      deleteReviewNotes: vi.fn(),
      refetchNotes: vi.fn(async () => {}),
      mutating: false,
      error: null,
    });
    const user = userEvent.setup();
    const { rerender } = render(<Page repoId="repo-a" />);
    await user.click(screen.getByRole('button', { name: 'View Notes (0)' }));
    await user.type(screen.getByRole('textbox', { name: 'File path' }), 'src/repo-a.ts');
    await user.type(screen.getByRole('textbox', { name: 'Note body' }), 'Repository A draft');

    // When: the page changes to repository B
    rerender(<Page repoId="repo-b" />);

    // Then: the keyed repository workspace closes the old modal
    expect(screen.queryByText('Your Notes (0)')).toBeNull();

    // When: the modal is opened for repository B
    await user.click(screen.getByRole('button', { name: 'View Notes (0)' }));

    // Then: no input from repository A is carried across the boundary
    expect(screen.getByRole('textbox', { name: 'File path' })).toHaveProperty('value', '');
    expect(screen.getByRole('textbox', { name: 'Note body' })).toHaveProperty('value', '');
  });

  it('copies notes to clipboard and shows tooltip', async () => {
    // Given: one note is available
    vi.mocked(useNotes).mockReturnValue({
      review: null,
      reviewStatusDismissed: false,
      dismissReviewStatus: vi.fn(),
      notes: [
        {
          id: 'n1',
          kind: 'line',
          path: 'f1',
          startLine: 10,
          endLine: 10,
          bucket: 'working',
          body: 'hello clipboard',
          createdAt: 100,
          staleness: { kind: 'live' },
        },
      ],
      addNote: vi.fn(),
      updateNote: vi.fn(),
      deleteNote: vi.fn(),
      clearNotes,
      deleteStaleNotes,
      deleteReviewNotes: vi.fn(),
      refetchNotes: vi.fn(async () => {}),
      mutating: false,
      error: null,
    });

    vi.useFakeTimers();
    render(<Page />);

    // Open modal using fireEvent because combining `userEvent` and `vi.useFakeTimers` causes async processing to hang
    fireEvent.click(screen.getByRole('button', { name: 'View Notes (1)' }));

    // Tooltip should not be there initially
    expect(screen.queryByText('Copied!')).toBeNull();

    // When: click copy
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    });

    // Then: writeText was called with formatted string
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('> f1#L10\nhello clipboard');

    // And: Tooltip should appear
    expect(screen.getByText('Copied!')).toBeDefined();

    // When: 2 seconds pass
    act(() => {
      vi.advanceTimersByTime(2000);
    });

    // Then: tooltip disappears
    expect(screen.queryByText('Copied!')).toBeNull();
    vi.useRealTimers();
  });

  describe('bulk notes deletion', () => {
    const deleteReviewNotes = vi.fn(async () => {});
    const liveNote: Note = {
      id: 'live',
      kind: 'line',
      path: 'f1',
      startLine: 1,
      endLine: 1,
      bucket: 'working',
      body: 'live note',
      createdAt: 100,
      staleness: { kind: 'live' },
    };
    const staleNote: Note = {
      id: 'stale',
      kind: 'file',
      path: 'f2',
      body: 'stale note',
      createdAt: 200,
      staleness: { kind: 'stale', reason: 'file-out-of-diff' },
    };

    function mockNotes(notes: Note[], mutating = false): void {
      vi.mocked(useNotes).mockReturnValue({
        review: null,
        reviewStatusDismissed: false,
        dismissReviewStatus: vi.fn(),
        notes,
        addNote: vi.fn(),
        updateNote: vi.fn(),
        deleteNote: vi.fn(),
        clearNotes,
        deleteStaleNotes,
        deleteReviewNotes,
        refetchNotes: vi.fn(async () => {}),
        mutating,
        error: null,
      });
    }

    it('runs the bulk deletion through the notes hook', async () => {
      // Given: the notes modal is open with a stale note
      mockNotes([liveNote, staleNote]);
      const user = userEvent.setup();
      render(<Page />);
      await user.click(screen.getByRole('button', { name: 'View Notes (2)' }));

      // When: the bulk action is confirmed
      await user.click(screen.getByRole('button', { name: 'Delete stale notes' }));
      await user.click(
        within(screen.getByRole('dialog', { name: 'Delete Stale Notes' })).getByRole('button', {
          name: 'Delete',
        }),
      );

      // Then: the page delegates to the hook, which owns the request and refetch
      expect(deleteStaleNotes).toHaveBeenCalledTimes(1);
    });

    it('passes the selected review ID to the notes hook', async () => {
      // Given: the notes modal contains a thread from an earlier review
      mockNotes([{ ...liveNote, reviewId: 'earlier' }, staleNote]);
      const user = userEvent.setup();
      render(<Page />);
      await user.click(screen.getByRole('button', { name: 'View Notes (2)' }));

      // When: the review deletion is confirmed
      await user.click(
        screen.getByRole('button', { name: /^Delete notes from earlier review at / }),
      );
      await user.click(
        within(screen.getByRole('dialog', { name: 'Delete Review Notes' })).getByRole('button', {
          name: 'Delete',
        }),
      );

      // Then: the page delegates deletion of that review to the hook
      expect(deleteReviewNotes).toHaveBeenCalledExactlyOnceWith('earlier');
    });

    it('disables the notes deletions while a mutation is in flight', async () => {
      // Given: a notes mutation is already running
      mockNotes([liveNote, staleNote], true);
      const user = userEvent.setup();
      render(<Page />);

      // When: the notes modal is opened
      await user.click(screen.getByRole('button', { name: 'View Notes (2)' }));

      // Then: the modal blocks a second request through either delete action
      expect(
        screen.getByRole<HTMLButtonElement>('button', { name: 'Delete stale notes' }).disabled,
      ).toBe(true);
      const perNoteDeletes = screen.getAllByRole<HTMLButtonElement>('button', { name: 'Delete' });
      expect(perNoteDeletes.every((button) => button.disabled)).toBe(true);
    });

    it('keeps the modal open when only the stale notes disappear', async () => {
      // Given: the notes modal is open with a live and a stale note
      mockNotes([liveNote, staleNote]);
      const user = userEvent.setup();
      const { rerender } = render(<Page />);
      await user.click(screen.getByRole('button', { name: 'View Notes (2)' }));

      // When: the refetch after the deletion leaves the live note behind
      mockNotes([liveNote]);
      rerender(<Page />);

      // Then: the modal stays open, only the stale section is gone
      expect(screen.getByText('Your Notes (1)')).toBeDefined();
      expect(screen.queryByText('Stale (1)')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Delete stale notes' })).toBeNull();
    });
  });
});
