export interface DevicePort {
  portName: string;
  isSupported: boolean;
  vid?: number;
  pid?: number;
  manufacturer?: string;
  product?: string;
  serialNumber?: string;
}
