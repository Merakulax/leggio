// Für Tests mit Tablet (node --import): ein Heimnetz vortäuschen, das nur aus diesem Rechner besteht
import os from 'node:os';
import { syncBuiltinESMExports } from 'node:module';
os.networkInterfaces = () => ({ WLAN: [{ address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', mac: '02:00:00:00:00:01', internal: false, cidr: '127.0.0.1/8' }] });
syncBuiltinESMExports();
