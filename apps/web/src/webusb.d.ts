/**
 * The subset of the WebUSB API the till uses (not yet in TypeScript's DOM lib).
 * https://wicg.github.io/webusb/
 */
interface USBEndpoint {
  endpointNumber: number;
  direction: 'in' | 'out';
  type: 'bulk' | 'interrupt' | 'isochronous';
}
interface USBAlternateInterface {
  endpoints: USBEndpoint[];
}
interface USBInterface {
  interfaceNumber: number;
  alternate: USBAlternateInterface;
  claimed: boolean;
}
interface USBConfiguration {
  interfaces: USBInterface[];
}
interface USBOutTransferResult {
  status: 'ok' | 'stall' | 'babble';
  bytesWritten: number;
}
interface USBDevice {
  vendorId: number;
  productId: number;
  productName?: string;
  manufacturerName?: string;
  opened: boolean;
  configuration: USBConfiguration | null;
  open(): Promise<void>;
  close(): Promise<void>;
  selectConfiguration(value: number): Promise<void>;
  claimInterface(n: number): Promise<void>;
  transferOut(endpoint: number, data: BufferSource): Promise<USBOutTransferResult>;
}
interface USB {
  getDevices(): Promise<USBDevice[]>;
  requestDevice(options: { filters: { vendorId?: number; classCode?: number }[] }): Promise<USBDevice>;
}
interface Navigator {
  readonly usb?: USB;
}
