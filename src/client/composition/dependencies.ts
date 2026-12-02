import type { KeyboardPlatform } from '../application/keyboard-shortcuts/keyboard-platform';
import type {
  BlobContentReader,
  DiffReader,
  FileContentReader,
  NotesGateway,
  RepositoryReader,
  RepositoryWriter,
  RepositoryChangeSource,
  ReviewStatusDismissals,
  WorkspaceActions,
} from '../application/ports';

export interface AppDependencies {
  keyboardPlatform: KeyboardPlatform;
  blobContentReader: BlobContentReader;
  diffReader: DiffReader;
  fileContentReader: FileContentReader;
  repositoryReader: RepositoryReader;
  repositoryWriter: RepositoryWriter;
  workspaceActions: WorkspaceActions;
  notesGateway: NotesGateway;
  reviewStatusDismissals: ReviewStatusDismissals;
  repositoryChangeSource: RepositoryChangeSource;
}
