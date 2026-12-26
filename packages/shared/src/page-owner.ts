/** 这一页是给谁画的：网页发请求、连协同时都带上用户 id。登录 cookie 是整个浏览器共用的，在别的标签页换了人登录之后，
 *  旧页面的请求会带着新人的身份：上一个人的页面替下一个人读写，下一个人的列表存到上一个人名下。对不上服务端就不照办。 */
export const PAGE_OWNER_HEADER = 'x-ramet-user'
export const PAGE_OWNER_PARAM = 'user'
/** 对不上时的 error（409）：网页收到就换成现在登录的人，整页从头来 */
export const SWITCHED_USER = 'switched user'
