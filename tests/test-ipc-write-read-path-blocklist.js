const os = require('os');
const fs = require('fs');
const path = require('path');

const { assert, finish, counters, stubModule } = require('./helpers/harness');
const { loadIpcRouter } = require('./helpers/ipc-router');
const { clearAllowedReadPaths, registerAllowedReadPath } = require('../electron/path-allowlist');
const { handleDialogCall, _clearAllowedWriteRoots } = require('../electron/dialog-handlers');

function makeRouter(tmpRoot, docsDir) {
  return loadIpcRouter({
    electron: {
      app: {
        isPackaged: true,
        getPath: (name) => {
          if (name === 'documents') return docsDir;
          if (name === 'downloads') return path.join(tmpRoot, 'dl');
          if (name === 'userData') return tmpRoot;
          throw new Error(`unknown path: ${name}`);
        },
      },
    },
  });
}

function makeRouterWithDialog(tmpRoot, docsDir, confirmResponse) {
  stubModule('electron/confirmation-bar', { confirmInApp: async () => ({ response: confirmResponse() }) });
  return loadIpcRouter({
    electron: {
      app: {
        isPackaged: true,
        getPath: (name) => {
          if (name === 'documents') return docsDir;
          if (name === 'downloads') return path.join(tmpRoot, 'dl');
          if (name === 'userData') return tmpRoot;
          throw new Error(`unknown path: ${name}`);
        },
      },
    },
  });
}

async function run() {
  console.log('Testing raw-output blocklist on registered read paths...\n');

  const tmpRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'antares-read-blocklist-'));
  const docsDir = path.join(tmpRoot, 'docs');
  const readDir = path.join(tmpRoot, 'origen');
  const customDir = path.join(tmpRoot, 'custom');
  for (const d of [docsDir, readDir, customDir]) await fs.promises.mkdir(d, { recursive: true });

  const router = makeRouter(tmpRoot, docsDir);

  try {
    _clearAllowedWriteRoots();
    clearAllowedReadPaths();

    const toolExe = path.join(readDir, 'herramienta.exe');
    await fs.promises.writeFile(toolExe, 'x');
    registerAllowedReadPath(toolExe);

    let fileBlocked = '';
    try {
      await router._validateAndResolveWriteParams({ outputPath: toolExe }, null);
    } catch (e) {
      fileBlocked = e.message;
    }
    assert(
      /no permitido/.test(fileBlocked),
      'sobrescribir un ejecutable registrado para lectura se rechaza',
    );

    const inform = path.join(readDir, 'informe.xlsx');
    let siblingBlocked = '';
    try {
      await router._validateAndResolveWriteParams({ outputPath: inform }, null);
    } catch (e) {
      siblingBlocked = e.message;
    }
    assert(
      /no está permitida/.test(siblingBlocked),
      'registrar un archivo para lectura no habilita escribir sus hermanos',
    );

    registerAllowedReadPath(readDir);
    const accepted = await router._validateAndResolveWriteParams({ outputPath: inform }, null);
    assert(
      accepted.outputPath === inform,
      'documento de los que produce Antares bajo directorio registrado se acepta',
    );

    let dirBlocked = '';
    try {
      await router._validateAndResolveWriteParams({ outputPath: path.join(readDir, 'setup.bat') }, null);
    } catch (e) {
      dirBlocked = e.message;
    }
    assert(
      /no permitido/.test(dirBlocked),
      'ejecutable bajo directorio registrado para lectura se rechaza',
    );

    const dialog = {
      async showOpenDialog() {
        return { canceled: false, filePaths: [customDir] };
      },
      async showSaveDialog() {
        return { canceled: true };
      },
    };
    await handleDialogCall('dialog_folder', { pickOnly: true }, dialog, { id: 1 });
    const deniedPreview = await router._validateAndResolveWriteParams({ destino: tmpRoot, files: [] }, null, 'preview');
    assert(deniedPreview.destino === undefined, 'preview cannot probe an unapproved directory');
    const allowedPreview = await router._validateAndResolveWriteParams({ destino: customDir, files: [] }, null, 'preview');
    assert(allowedPreview.destino === customDir, 'preview still checks collisions in the selected directory');
    let scriptBlocked = '';
    try {
      await router._validateAndResolveWriteParams(
        { outputPath: path.join(customDir, 'script.js') },
        null,
      );
    } catch (e) {
      scriptBlocked = e.message;
    }
    assert(
      /tipo de archivo no permitido/.test(scriptBlocked),
      'write root por diálogo no habilita binarios/scripts por el canal silencioso (ipc-bridge-025)',
    );
    const benign = await router._validateAndResolveWriteParams(
      { outputPath: path.join(customDir, 'informe.pdf') },
      null,
    );
    assert(
      benign.outputPath === path.join(customDir, 'informe.pdf'),
      'el artefacto legitimo del diálogo sigue escribiéndose en la raíz concedida',
    );

    const rootOverwrite = path.join(customDir, 'existente.xlsx');
    await fs.promises.writeFile(rootOverwrite, 'version-previa');
    const rootAllowRouter = makeRouterWithDialog(tmpRoot, docsDir, () => 0);
    assert(
      (await rootAllowRouter._validateAndResolveWriteParams({ outputPath: rootOverwrite }, null)).outputPath === rootOverwrite,
      'bajo write root la sobrescritura sigue exigiendo confirmación y puede aceptarse explícitamente',
    );
    const rootCancelTarget = path.join(customDir, 'cancelable-en-root.xlsx');
    await fs.promises.writeFile(rootCancelTarget, 'version-previa');
    const rootDenyRouter = makeRouterWithDialog(tmpRoot, docsDir, () => 1);
    let rootOverwriteCancelled = '';
    try {
      await rootDenyRouter._validateAndResolveWriteParams({ outputPath: rootCancelTarget }, null);
    } catch (e) {
      rootOverwriteCancelled = e.message;
    }
    assert(/cancelada/.test(rootOverwriteCancelled), 'una write root ya no permite sobrescribir silenciosamente');

    for (const [method, key, extension] of [
      ['db_template', 'path', '.xlsx'], ['html_to_pdf', 'outputPath', '.pdf'],
    ]) {
      const base = path.join(customDir, `destino-${method}`);
      await fs.promises.writeFile(base + extension, 'original');
      let denied = false;
      try {
        await rootDenyRouter._validateAndResolveWriteParams({ [key]: base }, null, method);
      } catch (err) {
        denied = /cancelada/.test(err.message);
      }
      assert(denied, `${method} autoriza el nombre que se escribe, incluida la extensión`);
      const fresh = base + '-nuevo';
      assert((await rootDenyRouter._validateAndResolveWriteParams({ [key]: fresh }, null, method))[key] === fresh,
        `${method} admite un archivo nuevo sin cambiar el contrato de entrada`);
    }

    let pdfResponse = 0;
    const pdfRouter = makeRouterWithDialog(tmpRoot, docsDir, () => pdfResponse);
    for (const [method, key] of [
      ['design_export_pdf', 'output_path'], ['canvas_export_cmyk_pdf', 'outputPath'],
    ]) {
      const input = path.join(customDir, '  Informe   final  ');
      const finalPdf = path.join(customDir, 'Informe final.pdf');
      const body = { [key]: input, overwrite: true, _pdf_output_authorization: { destination: toolExe } };
      const newFile = await pdfRouter._validateAndResolveWriteParams(body, null, method);
      assert(newFile._pdf_output_authorization?.destination === finalPdf, 'Python receives only the real authorized PDF name');
      assert(newFile._pdf_output_authorization?.existing === null, 'a new PDF has no overwrite authorization');
      await fs.promises.writeFile(finalPdf, 'anterior');
      let denied = false;
      pdfResponse = 1;
      try {
        await pdfRouter._validateAndResolveWriteParams(body, null, method);
      } catch (err) {
        denied = /cancelada/.test(err.message);
      }
      assert(denied, 'the normalized existing PDF requires confirmation');
      pdfResponse = 0;
      const confirmed = await pdfRouter._validateAndResolveWriteParams(body, null, method);
      assert(confirmed._pdf_output_authorization?.existing?.length === 4, 'confirmed overwrite is bound to the existing file');
      pdfResponse = 1;
      let secondDenied = false;
      try {
        await pdfRouter._validateAndResolveWriteParams(body, null, method);
      } catch (err) {
        secondDenied = /cancelada/.test(err.message);
      }
      assert(secondDenied, 'a second PDF request requires its own overwrite confirmation');
      await fs.promises.unlink(finalPdf);
    }

    const dangling = path.join(customDir, 'colgante.xlsx');
    let symlinkCreated = false;
    try {
      fs.symlinkSync(path.join(customDir, 'objetivo-inexistente.xlsx'), dangling, 'file');
      symlinkCreated = true;
    } catch {}
    if (symlinkCreated) {
      let danglingRejected = '';
      try {
        await router._validateAndResolveWriteParams({ outputPath: dangling }, null);
      } catch (e) {
        danglingRejected = e.message;
      }
      assert(/symlink/.test(danglingRejected), 'un symlink colgante no puede usarse como salida');
    }
  } finally {
    _clearAllowedWriteRoots();
    clearAllowedReadPaths();
  }

  try {
    _clearAllowedWriteRoots();
    clearAllowedReadPaths();
    registerAllowedReadPath(readDir);

    const confirmTarget = path.join(readDir, 'confirmable.xlsx');
    await fs.promises.writeFile(confirmTarget, 'version-previa');
    const allowRouter = makeRouterWithDialog(tmpRoot, docsDir, () => 0);
    const acceptedOverwrite = await allowRouter._validateAndResolveWriteParams(
      { outputPath: confirmTarget },
      null,
    );
    assert(
      acceptedOverwrite.outputPath === confirmTarget,
      'la confirmación concedida permite la sobrescritura puntual',
    );

    const cancelTarget = path.join(readDir, 'cancelable.xlsx');
    await fs.promises.writeFile(cancelTarget, 'version-previa');
    const denyRouter = makeRouterWithDialog(tmpRoot, docsDir, () => 1);
    let overwriteCancelled = '';
    try {
      await denyRouter._validateAndResolveWriteParams({ outputPath: cancelTarget }, null);
    } catch (e) {
      overwriteCancelled = e.message;
    }
    assert(
      /cancelada/.test(overwriteCancelled),
      'cancelar la confirmación bloquea la sobrescritura',
    );

    const freshTarget = path.join(readDir, 'nuevo-informe.xlsx');
    const freshRouter = makeRouterWithDialog(tmpRoot, docsDir, () => 1);
    const freshAllowed = await freshRouter._validateAndResolveWriteParams({ outputPath: freshTarget }, null);
    assert(
      freshAllowed.outputPath === freshTarget && !fs.existsSync(freshTarget),
      'un fichero NUEVO no pide confirmación (solo la sobrescritura)',
    );
  } finally {
    _clearAllowedWriteRoots();
    clearAllowedReadPaths();
  }

  console.log(`\n${counters.passed} passed, ${counters.failed} failed`);
  finish();
}

run();
