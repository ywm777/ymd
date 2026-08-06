/** 根据背景色选择可读文字色 */

export function adaptiveTextColor(background: string): string {
  const red = parseInt(background.slice(1, 3), 16) / 255
  const green = parseInt(background.slice(3, 5), 16) / 255
  const blue = parseInt(background.slice(5, 7), 16) / 255
  const linear = (value: number) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
  const luminance = 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue)
  return luminance > 0.42 ? '#20262e' : '#ffffff'
}
