export function WindowPicker({
  value,
  onChange,
}: {
  value: number;
  onChange: (n: number) => void;
}) {
  return (
    <label className="window-picker">
      分析开头{" "}
      <select
        aria-label="开头分析时长"
        value={[3, 5, 10].includes(value) ? String(value) : "custom"}
        onChange={(e) =>
          onChange(e.target.value === "custom" ? 8 : Number(e.target.value))
        }
      >
        <option value="3">前3秒</option>
        <option value="5">前5秒</option>
        <option value="10">前10秒</option>
        <option value="custom">自定义</option>
      </select>
      {![3, 5, 10].includes(value) && (
        <input
          aria-label="自定义分析秒数"
          type="number"
          min="1"
          max="30"
          step="1"
          value={value}
          onChange={(e) =>
            onChange(
              Math.max(
                1,
                Math.min(30, Math.round(Number(e.target.value) || 1)),
              ),
            )
          }
        />
      )}
      <span>秒数范围1–30，短视频按实际时长</span>
    </label>
  );
}
