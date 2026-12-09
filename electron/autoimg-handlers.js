const { getMainWindow } = require('./window-manager');

const sheets = require('./google-sheets-service');
const drive = require('./google-drive-service');
const engine = require('./autoimg-sync-engine');
const { sanitizeError, sanitizeErrorMessage, sanitizeErrorText, assertNoSecretInObject } = require('./autoimg-security');
const { assertAllowedSheetRange } = require('./autoimg-sheet-ranges');
const { emit } = require('./autoimg-notify');
const { runLocked } = require('./autoimg-operations');

async function handleAutoimgCall(method, params = {}) {
  try {
    switch (method) {
      case 'autoimg_oauth_config_status': {
        const { isConfidentialStorage } = require('./autoimg-secure-storage');
        const result = { ...sheets.getOAuthConfigStatus(), storage_confidential: isConfidentialStorage() };
        assertNoSecretInObject(result);
        return result;
      }

      case 'autoimg_oauth_config_save': {
        const clientId = typeof params.client_id === 'string' ? params.client_id : '';
        const { dialog } = require('electron');
        const win = getMainWindow();
        const confirm = await dialog.showMessageBox(win || undefined, {
          type: 'warning',
          buttons: ['Cancelar', 'Guardar'],
          defaultId: 0,
          cancelId: 0,
          title: 'Guardar credenciales OAuth',
          message: '¿Guardar el Client ID de Google OAuth?',
          detail: 'Solo continúa si obtuviste este Client ID desde tu propio proyecto de Google Cloud (aplicación de escritorio). El flujo autoriza con PKCE y no necesita Client Secret.',
        });
        if (confirm.response !== 1) {
          return { success: false, cancelled: true };
        }
        const result = sheets.saveOAuthConfig(clientId);
        return result;
      }

      case 'autoimg_sheets_auth_url': {
        const { shell } = require('electron');
        const result = await sheets.beginBrowserOAuthFlow(
          (status) => emit('autoimg.auth.complete', status),
          (err) => emit('autoimg.auth.error', {
            message: sanitizeErrorText(err),
          }),
        );
        await shell.openExternal(result.url);
        return { ...result, opened: true };
      }

      case 'autoimg_sheets_auth_cancel':
        sheets.cancelBrowserOAuthFlow();
        return { success: true };

      case 'autoimg_sheets_auth_status': {
        const result = await sheets.getAuthStatus();
        assertNoSecretInObject(result);
        return result;
      }

      case 'autoimg_sheets_auth_revoke':
        return await sheets.revokeAuth();

      case 'autoimg_sheets_open':
        return await runLocked('sheet_open', async () => {
          const result = await sheets.openSpreadsheet(params.sheet_id || params.url || '');
          let persistence = { persisted: true };
          if (result?.sheet_id) {
            persistence = await engine.persistSheetIdConfig(result.sheet_id);
          }
          return {
              ...result,
              config_persisted: persistence.persisted,
              ...(persistence.error ? { config_error: sanitizeErrorMessage(persistence.error) } : {}),
            };
        });

      case 'autoimg_sheets_get_config':
        return await sheets.restorePersistedSheet();

      case 'autoimg_sheets_read_range': {
        const range = assertAllowedSheetRange(params.range);
        return await sheets.readRange(range);
      }

      case 'autoimg_sheets_write_range': {
        const range = assertAllowedSheetRange(params.range);
        return await sheets.writeRange(range, params.values);
      }

      case 'autoimg_sheets_append_row': {
        const range = assertAllowedSheetRange(params.range);
        return await sheets.appendRow(range, params.values);
      }

      case 'autoimg_drive_list_folder': {
        const folderId = drive.assertValidFolderId(params.folder_id);
        const files = await drive.listFolder(folderId);
        return { files };
      }

      case 'autoimg_drive_scan_nis': {
        const folderId = drive.assertValidFolderId(params.folder_id);
        return await drive.scanNis(folderId, params.folder_name || '');
      }

      case 'autoimg_drive_verify_folder':
        return await drive.verifyFolder(params.folder_id || params.url || '');

      case 'autoimg_drive_folder_preview': {
        const folderId = drive.assertValidFolderId(params.folder_id || params.url || '');
        return await drive.previewFolder(folderId, { force: Boolean(params.force) });
      }

      case 'autoimg_drive_status':
        return await drive.getDriveStatus();

      case 'autoimg_folders_list':
        return await engine.listFolders({ force: Boolean(params.force) });

      case 'autoimg_folders_add':
        return await engine.addFolder(params);

      case 'autoimg_folders_remove': {
        const folderId = typeof params.folder_id === 'string' ? params.folder_id : '';
        const result = await engine.removeFolder(params);
        if (folderId) drive.invalidateFolderPreview(folderId);
        return result;
      }

      case 'autoimg_folders_toggle':
        return await engine.toggleFolder(params);

      case 'autoimg_scan_all':
        return await engine.scanAll();

      case 'autoimg_scan_and_sync':
        return await engine.scanAndSync();

      case 'autoimg_sync_to_sheet':
        return await engine.syncToSheet();

      case 'autoimg_sync_from_sheet':
        return await engine.syncFromSheet();

      case 'autoimg_rename_export':
        return await engine.renameExport({
            dest_folder_id: params.dest_folder_id || params.folder_id || params.url || '',
            only_completos: params.only_completos !== false,
          });

      case 'autoimg_rename_dest_config':
        return await engine.getRenameDestConfig();

      case 'autoimg_arrastre_list':
        return await engine.listArrastre({ force: Boolean(params.force) });

      case 'autoimg_logs_list':
        return await engine.listLogs({ force: Boolean(params.force) });

      case 'autoimg_bootstrap':
        return await engine.bootstrap({ refresh: params.refresh !== false });

      case 'autoimg_auto_sync_toggle':
        return await engine.setAutoSync(params.enabled);

      case 'autoimg_cancel_operation':
        return engine.cancelOperation();

      case 'autoimg_operation_status':
        return engine.getOperationStatus();

      case 'autoimg_status':
        return await engine.getStatus();

      default:
        throw new Error(`Método nativo no soportado: ${method}`);
    }
  } catch (err) {
    throw sanitizeError(err);
  }
}

module.exports = { handleAutoimgCall };
