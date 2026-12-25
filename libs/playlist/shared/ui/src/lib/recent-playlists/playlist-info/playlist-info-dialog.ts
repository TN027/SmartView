import type { MatDialog, MatDialogConfig } from '@angular/material/dialog';
import type { PlaylistMeta } from '@iptvnator/shared/interfaces';
import { dialogSize } from '@iptvnator/ui/dialog/dialog-size';

let loadingDialog = false;

/**
 * Opens the source properties dialog. The dialog, its form and the Material
 * fields it uses load on first use: every caller (dashboard, header, source
 * switcher, Sources, the error view) is on screen long before anyone asks
 * for the properties of a source.
 */
export async function openPlaylistInfoDialog(
    _dialog: Pick<MatDialog, 'open'>,
    _playlist: PlaylistMeta
): Promise<void> {
    // Mandatory owner-managed-only mode: customers cannot view/edit/export IPTV credentials.
    return;
}
