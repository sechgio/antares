import ctypes

from backend.core import printing


class FakeGdi:
    def __init__(self, fail=""):
        self.calls = []
        self.fail = fail

    def CreateDCW(self, *args):
        self.calls.append(("open", args[1]))
        return 1

    def GetDeviceCaps(self, dc, index):
        return 1000 if index == 8 else 1500

    def SetStretchBltMode(self, *args):
        return 1

    def StartDocW(self, dc, info):
        self.calls.append(("start", info._obj.name))
        return 42

    def StartPage(self, dc):
        self.calls.append(("page",))
        return 1

    def StretchDIBits(self, *args):
        header = args[10]._obj
        assert header.bits == 32 and header.height < 0
        assert len(args[9]) == header.width * -header.height * 4
        assert args[3] <= 1000 and args[4] <= 1500
        self.calls.append(("bitmap", header.width, header.height))
        return 0 if self.fail == "bitmap" else -header.height

    def EndPage(self, dc):
        return 1

    def EndDoc(self, dc):
        self.calls.append(("end",))
        return 0 if self.fail == "end" else 1

    def AbortDoc(self, dc):
        self.calls.append(("abort",))
        return 1

    def DeleteDC(self, dc):
        self.calls.append(("close",))
        return 1


class CountingSpool:
    def __init__(self):
        self.enum_calls = 0
        self.printers = (printing._PrinterInfo * 1)(printing._PrinterInfo("Uno", None, 0))

    def EnumPrintersW(self, flags, name, level, buffer, size, needed, count):
        self.enum_calls += 1
        needed._obj.value = ctypes.sizeof(self.printers)
        count._obj.value = 1
        if buffer is not None:
            ctypes.memmove(buffer, self.printers, needed._obj.value)
            return 1
        return 0

    def GetDefaultPrinterW(self, buffer, size):
        return 0


class OptionsSpool:
    def __init__(self, reject_duplex=False):
        self.reject_duplex = reject_duplex
        self.modes = []
        self.paper = []

    def OpenPrinterW(self, *args):
        return 1

    def ClosePrinter(self, *args):
        return 1

    def DocumentPropertiesW(self, hwnd, handle, printer, output, source, flags):
        if not flags:
            return ctypes.sizeof(printing._Devmode)
        dev = printing._Devmode.from_buffer(output)
        if source is None:
            assert flags == 2
            dev.dmCopies = 3
        else:
            assert flags == 10
            assert dev.dmFields & 0x1800 == 0x1800
            self.modes.append((dev.dmColor, dev.dmDuplex, dev.dmCopies))
            if dev.dmFields & 3 == 3:
                self.paper.append((dev.dmPaperSize, dev.dmOrientation))
            if self.reject_duplex:
                dev.dmDuplex = 1
        return 1


class PaperSpool(OptionsSpool):
    def __init__(self):
        super().__init__()
        self.info = printing._PrinterInfo5("Prueba", "Puerto", 0, 0, 0)
        self.dimensions = [(2100, 2970), (1480, 2100), (2159, 2794), (1230, 1900)]
        self.closed = 0

    def GetPrinterW(self, handle, level, buffer, size, needed):
        assert level == 5
        needed._obj.value = ctypes.sizeof(self.info)
        if buffer is None:
            return 0
        ctypes.memmove(buffer, ctypes.byref(self.info), size)
        return 1

    def ClosePrinter(self, handle):
        self.closed += 1
        return 1

    def DeviceCapabilitiesW(self, name, port, flag, output, devmode):
        assert (name, port, flag, devmode) == ("Prueba", "Puerto", 3, None)
        for index, (w, h) in enumerate(self.dimensions):
            output[index].x, output[index].y = w, h
        return len(self.dimensions)

    def DocumentPropertiesW(self, hwnd, handle, printer, output, source, flags):
        if not flags:
            return ctypes.sizeof(printing._Devmode)
        if source is not None:
            dev = printing._Devmode.from_buffer(output)
            if dev.dmPaperSize == 11:
                dev.dmPaperSize = 9
            if dev.dmPaperSize == 1:
                dev.dmDuplex = 1
            if dev.dmPaperSize == 9:
                dev.dmOrientation = 1
        return 1


class ModeSpool(PaperSpool):
    def __init__(self, color=1, duplex=1):
        super().__init__()
        self.features = {32: color, 7: duplex}
        self.requests = []

    def DeviceCapabilitiesW(self, name, port, flag, output, devmode):
        if flag in self.features:
            assert (name, port, output, devmode) == ("Prueba", "Puerto", None, None)
            return self.features[flag]
        return super().DeviceCapabilitiesW(name, port, flag, output, devmode)

    def DocumentPropertiesW(self, hwnd, handle, printer, output, source, flags):
        result = super().DocumentPropertiesW(hwnd, handle, printer, output, source, flags)
        if source is not None:
            dev = printing._Devmode.from_buffer(output)
            self.requests.append((dev.dmColor, dev.dmDuplex))
            if dev.dmPaperSize == 1:
                dev.dmColor = 1
            if dev.dmDuplex == 2:
                dev.dmDuplex = 1
        return result
