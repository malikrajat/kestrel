// Re-export mock helpers used by unit tests without importing the full mock
// backend entry point in every test file.
export { mockFsHome } from "@/lib/ipc/mock_fs";
export { mockScanCompressPaths } from "@/lib/ipc/mock_phase11";
