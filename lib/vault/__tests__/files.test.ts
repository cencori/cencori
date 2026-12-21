import { describe, expect, it } from 'vitest';
import { bytesFromBase64, FILE_MAX_BYTES, validateFileBytes, validateFilename } from '../files';
import { VaultError } from '../vault';

describe('vault files', () => {
    it('keeps the filename, without any path, and types it by extension', () => {
        expect(validateFilename('C:\\Users\\ada\\Ada CV.PDF')).toEqual({ filename: 'Ada CV.PDF', contentType: 'application/pdf' });
        expect(validateFilename('/tmp/cover-letter.docx').contentType).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
        expect(validateFilename('photo.jpg').contentType).toBe('image/jpeg');
    });

    it('refuses files a form should never get, and names with no extension', () => {
        for (const name of ['run.exe', 'page.html', 'script.js', 'cv', '', undefined]) {
            expect(() => validateFilename(name)).toThrow(VaultError);
        }
    });

    it('reads base64, plain or as a data URL', () => {
        expect(Buffer.from(bytesFromBase64('aGVsbG8=')).toString()).toBe('hello');
        expect(Buffer.from(bytesFromBase64('data:application/pdf;base64,aGVs\nbG8=')).toString()).toBe('hello');
        expect(() => bytesFromBase64('not base64!')).toThrow(VaultError);
        expect(() => bytesFromBase64(undefined)).toThrow(VaultError);
    });

    it('holds files up to 5 MB', () => {
        expect(validateFileBytes(new Uint8Array(FILE_MAX_BYTES)).byteLength).toBe(FILE_MAX_BYTES);
        expect(() => validateFileBytes(new Uint8Array(FILE_MAX_BYTES + 1))).toThrow('5 MB');
        expect(() => validateFileBytes(new Uint8Array(0))).toThrow('empty');
    });
});
