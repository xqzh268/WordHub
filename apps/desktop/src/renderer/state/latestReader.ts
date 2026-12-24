type Read<Location extends string[], T> = (
  ...location: Location
) => Promise<T | undefined>;
type Write<Location extends string[], T> = (
  value: T,
  ...location: Location
) => void;

/** 同一位置同时只读一次；读取期间的多次触发合并为随后再读一次。结果只写回它自己的位置。 */
export function createLatestReader<Location extends string[], T>(
  read: Read<Location, T>,
  write: Write<Location, T>,
) {
  /** 正在读取的位置；值为 true 表示这次读到的可能已经过时。 */
  const reading = new Map<string, boolean>();
  return {
    async refresh(...location: Location): Promise<void> {
      const key = location.join("/");
      if (reading.has(key)) {
        reading.set(key, true);
        return;
      }
      let value: T | undefined;
      do {
        reading.set(key, false);
        // 后台暂时不可用时保持现状，下一次事件或切换会再读
        value = await read(...location).catch(() => undefined);
      } while (reading.get(key));
      reading.delete(key);
      if (value) write(value, ...location);
    },
    /** 写入操作返回的最新值；此前发出的读取作废重读。 */
    accept(value: T, ...location: Location) {
      const key = location.join("/");
      if (reading.has(key)) reading.set(key, true);
      write(value, ...location);
    },
  };
}
