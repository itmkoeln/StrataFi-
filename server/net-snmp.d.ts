declare module 'net-snmp' {
  export interface SnmpV3User {
    name: string;
    level: number;
    authProtocol?: number;
    authKey?: string;
    privProtocol?: number;
    privKey?: string;
  }

  export interface SnmpSessionOptions {
    port?: number;
    retries?: number;
    timeout?: number;
    transport?: 'udp4' | 'udp6';
    version?: number;
  }

  export type TableResult = Record<string, Record<string, unknown>>;

  export interface SnmpSession {
    tableColumns(
      oid: string,
      columns: number[],
      maxRepetitions: number,
      callback: (error: Error | null, table?: TableResult) => void
    ): void;
    close(): void;
  }

  export const Version3: number;

  export const SecurityLevel: {
    noAuthNoPriv: number;
    authNoPriv: number;
    authPriv: number;
  };

  export const AuthProtocols: {
    none: number;
    md5: number;
    sha: number;
    sha256: number;
    sha512: number;
  };

  export const PrivProtocols: {
    none: number;
    des: number;
    aes: number;
    aes256b: number;
    aes256r: number;
  };

  export function createV3Session(
    target: string,
    user: SnmpV3User,
    options?: SnmpSessionOptions
  ): SnmpSession;
}
