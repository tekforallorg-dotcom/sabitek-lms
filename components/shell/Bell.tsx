'use client'
import Link from 'next/link'
import { useNotifications } from '@/hooks/useNotifications'
import { shortDate } from '@/lib/instructor-home/dates'
import { Icon } from './icons'
import { usePopover } from './usePopover'
import css from './shell.module.css'

export default function Bell() {
  const { open, setOpen, box, button } = usePopover()
  const { items, failed, unread, markAllRead, markOneRead } = useNotifications(open)

  return (
    <div className={css.anchor} ref={box}>
      <button
        ref={button}
        type="button"
        className={css.bell}
        aria-expanded={open}
        aria-label={unread > 0 ? `Notifications, ${unread} not read` : 'Notifications'}
        onClick={() => setOpen(!open)}
      >
        <Icon name="bell" />
        {unread > 0 && <span aria-hidden="true">{unread > 9 ? '9+' : unread}</span>}
      </button>

      {open && (
        <div className={`${css.popover} ${css.notices}`}>
          <div className={css.noticesTop}>
            <h2 className={css.h3}>Notifications</h2>
            {unread > 0 && (
              <button type="button" className={css.textButton} onClick={markAllRead}>
                Mark all read
              </button>
            )}
          </div>
          {failed ? (
            <p className={css.popoverNote}>We couldn’t load your notifications. Close this and open it again.</p>
          ) : items.length === 0 ? (
            <p className={css.popoverNote}>Nothing yet.</p>
          ) : (
            <ul className={css.noticeList}>
              {items.map((item) => {
                const words = (
                  <>
                    <span className={item.read_at ? undefined : css.strong}>
                      {!item.read_at && <span className={css.srOnly}>Not read: </span>}
                      {item.title}
                    </span>
                    {item.body && <span className={css.noticeBody}>{item.body}</span>}
                    <span className={css.quiet}>{shortDate(item.created_at)}</span>
                  </>
                )
                return (
                  <li key={item.id}>
                    <Link
                      href={item.href || '/dashboard'}
                      className={css.notice}
                      onClick={() => {
                        if (!item.read_at) markOneRead(item.id)
                        setOpen(false)
                      }}
                    >
                      {words}
                    </Link>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
