/**
 * Sentences about writing an AI agent's config file (src/services/mcp/clients/autoConfigure.ts). Pure, so the main process
 * (answers of mcp:clients:configure / unconfigure) and the page (the line under an agent whose file Deplao will not touch) say
 * the same thing. No sentence names a file or a folder, and none can hold a token. The page adds "paste the config by hand"
 * where that helps (the install guide); the removal has no such way, so it is not in these.
 */
import { tr } from '../i18n';
import type { McpConfigError } from './types';

/** Why Deplao leaves the agent's config file alone (McpClientDetect.configError). */
export function configErrorText(error: McpConfigError): string {
    switch (error) {
        case 'symlink':
            return tr('Tệp cấu hình là liên kết tượng trưng (symlink), nên Deplao không tự sửa.');
        case 'too_large':
            return tr('Tệp cấu hình lớn bất thường (trên 5 MB), nên Deplao không tự sửa.');
        case 'not_object':
            return tr('Tệp cấu hình có cấu trúc lạ (không phải một đối tượng JSON), nên Deplao không tự sửa.');
        case 'layout':
            return tr('Tệp cấu hình ghi danh sách máy chủ MCP theo kiểu khác, nên Deplao không tự sửa.');
        default:
            return tr('Tệp cấu hình sai cú pháp hoặc không đọc được, nên Deplao không tự sửa.');
    }
}

/** The text for a failed write: the failure code of mcp:clients:configure / unconfigure, `detail` the operating system code if any. */
export function configFailureText(code: string, configError?: McpConfigError, detail?: string): string {
    switch (code) {
        case 'NOT_SUPPORTED':
            return tr('Deplao chưa tự ghi được cấu hình cho AI agent này.');
        case 'NOT_INSTALLED':
            return tr('Không thấy AI agent này trên máy. Cài và mở nó một lần rồi thử lại.');
        case 'INVALID_TOKEN':
            return tr('Token này không còn dùng được. Tạo lại token rồi thử lại.');
        case 'BRIDGE_MISSING':
            return tr('Bản Deplao này chưa có bộ cầu nối cho Claude Desktop. Cài lại Deplao rồi thử lại.');
        case 'CONFIG_SYMLINK':
            return configErrorText('symlink');
        case 'CONFIG_TOO_LARGE':
            return configErrorText('too_large');
        case 'CONFIG_INVALID':
            return configErrorText(configError === 'not_object' || configError === 'layout' ? configError : 'parse');
        default:
            break;
    }
    switch (detail) {
        case 'EACCES':
        case 'EPERM':
        case 'EROFS':
        case 'EBUSY':
            return tr('Không ghi được vào tệp cấu hình. Đóng AI agent đó nếu đang mở, kiểm tra quyền của tệp rồi thử lại.');
        case 'ENOSPC':
            return tr('Ổ đĩa đầy nên chưa ghi được tệp cấu hình. Giải phóng bớt dung lượng rồi thử lại.');
        default:
            return tr('Chưa ghi được tệp cấu hình. Thử lại nhé.');
    }
}
